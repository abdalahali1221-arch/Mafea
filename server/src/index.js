import express from "express";
import cors from "cors";
import { createServer } from "node:http";
import { Server } from "socket.io";
import { randomInt, randomUUID } from "node:crypto";

const app = express();
app.use(cors({ origin: process.env.CLIENT_ORIGIN?.split(",") || "*" }));
app.get("/health", (_req, res) => res.json({ ok: true, service: "mafia-online" }));
const httpServer = createServer(app);
const io = new Server(httpServer, {
  cors: { origin: process.env.CLIENT_ORIGIN?.split(",") || "*", methods: ["GET", "POST"] }
});

const rooms = new Map();
const ROLE_DEFS = {
  doctor: { name: "الدكتور", team: "good", fixed: true },
  goodSniper: { name: "قناص الصالحين", team: "good", fixed: true },
  detective: { name: "المحقق", team: "good", fixed: true },
  mayor: { name: "عمدة الصالحين", team: "good", fixed: true },
  citizen: { name: "المواطن الصالح", team: "good", fixed: false },
  godfather: { name: "شيخ المافيا", team: "mafia", fixed: true },
  mafiaSniper: { name: "قناص المافيا", team: "mafia", fixed: true },
  mafia: { name: "المافيا", team: "mafia", fixed: false }
};

function code() {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  return Array.from({ length: 5 }, () => chars[randomInt(chars.length)]).join("");
}
function roomBySocket(socket) {
  for (const room of rooms.values()) {
    if (room.adminSocket === socket.id || [...room.players.values()].some(p => p.socketId === socket.id)) return room;
  }
  return null;
}
function publicState(room, socketId) {
  const me = [...room.players.values()].find(p => p.socketId === socketId);
  return {
    code: room.code, phase: room.phase, round: room.round,
    players: [...room.players.values()].map(p => ({ id: p.id, name: p.name, alive: p.alive, connected: !!p.socketId })),
    roleCounts: room.roleCounts, voteCounts: room.voteCounts || {},
    leaders: room.leaders || [], defenseEndsAt: room.defenseEndsAt || null,
    isAdmin: room.adminSocket === socketId,
    myRole: me?.role ? { key: me.role, ...ROLE_DEFS[me.role] } : null,
    mafiaPartners: me?.role === "godfather" || me?.role === "mafiaSniper"
      ? [...room.players.values()].filter(p => p.id !== me.id && ["godfather","mafiaSniper"].includes(p.role)).map(p => p.name)
      : []
  };
}
function emitRoom(room) {
  for (const p of room.players.values()) if (p.socketId) io.to(p.socketId).emit("state", publicState(room, p.socketId));
  if (room.adminSocket) io.to(room.adminSocket).emit("state", publicState(room, room.adminSocket));
}
function fail(socket, message) { socket.emit("errorMessage", message); }
function roleDeck(counts) {
  const deck = [];
  for (const [key, def] of Object.entries(ROLE_DEFS)) {
    const n = counts[key] ?? (def.fixed ? 1 : 0);
    if (!Number.isInteger(n) || n < 0) throw new Error("أعداد الشخصيات غير صحيحة");
    if (def.fixed && n !== 1) throw new Error(`الشخصية ${def.name} يجب أن تكون نسخة واحدة`);
    for (let i = 0; i < n; i++) deck.push(key);
  }
  return deck;
}
function shuffle(a) {
  for (let i = a.length - 1; i > 0; i--) {
    const j = randomInt(i + 1); [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}
function countsOf(votes) {
  const out = {};
  for (const target of votes.values()) out[target] = (out[target] || 0) + 1;
  return out;
}
function leadersOf(counts) {
  const max = Math.max(0, ...Object.values(counts));
  return max ? Object.keys(counts).filter(id => counts[id] === max) : [];
}
function resetVotes(room) { room.votes = new Map(); room.voteCounts = {}; room.leaders = []; }

io.on("connection", socket => {
  socket.on("createRoom", ({ adminName }) => {
    const roomCode = code();
    const room = {
      code: roomCode, adminSocket: socket.id, adminName: String(adminName || "المدير").slice(0, 24),
      players: new Map(), phase: "lobby", round: 0, roleCounts: null,
      votes: new Map(), voteCounts: {}, leaders: [], defenseEndsAt: null, timer: null
    };
    rooms.set(roomCode, room);
    socket.join(roomCode);
    socket.emit("created", { code: roomCode });
    emitRoom(room);
  });

  socket.on("joinRoom", ({ code: rawCode, name }) => {
    const room = rooms.get(String(rawCode || "").toUpperCase());
    const cleanName = String(name || "").trim().slice(0, 24);
    if (!room || !cleanName) return fail(socket, "رمز الغرفة أو الاسم غير صحيح");
    if (room.phase !== "lobby") return fail(socket, "اللعبة بدأت، لا يمكن الانضمام الآن");
    if ([...room.players.values()].some(p => p.name.toLowerCase() === cleanName.toLowerCase())) return fail(socket, "الاسم مستخدم في هذه الغرفة");
    const player = { id: randomUUID(), name: cleanName, socketId: socket.id, alive: true, role: null };
    room.players.set(player.id, player);
    socket.join(room.code);
    socket.emit("joined", { playerId: player.id, code: room.code });
    emitRoom(room);
  });

  socket.on("adminStart", ({ counts }) => {
    const room = roomBySocket(socket);
    if (!room || room.adminSocket !== socket.id) return fail(socket, "هذا الإجراء للمدير فقط");
    if (room.phase !== "lobby" || room.players.size < 2) return fail(socket, "أضف لاعبين اثنين على الأقل");
    try {
      const deck = roleDeck(counts || {});
      if (deck.length !== room.players.size) return fail(socket, `عدد الكروت (${deck.length}) لا يساوي عدد اللاعبين (${room.players.size})`);
      shuffle(deck);
      const ps = [...room.players.values()];
      ps.forEach((p, i) => { p.role = deck[i]; p.alive = true; });
      room.roleCounts = counts;
      room.phase = "ready"; room.round = 1;
      emitRoom(room);
    } catch (e) { fail(socket, e.message); }
  });

  socket.on("adminOpenVote", () => {
    const room = roomBySocket(socket);
    if (!room || room.adminSocket !== socket.id) return fail(socket, "للمدير فقط");
    if (!["ready", "results"].includes(room.phase)) return fail(socket, "لا يمكن بدء التصويت الآن");
    resetVotes(room); room.phase = "vote"; emitRoom(room);
  });

  socket.on("castVote", ({ targetId }) => {
    const room = roomBySocket(socket);
    const voter = room && [...room.players.values()].find(p => p.socketId === socket.id);
    if (!room || room.phase !== "vote" || !voter?.alive) return fail(socket, "التصويت غير متاح");
    const target = room.players.get(targetId);
    if (!target || !target.alive || target.id === voter.id) return fail(socket, "اختيار اللاعب غير صالح");
    room.votes.set(voter.id, targetId);
    room.voteCounts = countsOf(room.votes);
    emitRoom(room); // no voter identities or individual selections are sent
  });

  socket.on("adminCloseVote", () => {
    const room = roomBySocket(socket);
    if (!room || room.adminSocket !== socket.id) return fail(socket, "للمدير فقط");
    if (room.phase !== "vote") return fail(socket, "لا يوجد تصويت مفتوح");
    room.voteCounts = countsOf(room.votes);
    room.leaders = leadersOf(room.voteCounts);
    if (!room.leaders.length) return fail(socket, "لا توجد أصوات");
    room.phase = "defense"; room.defenseEndsAt = Date.now() + 60000;
    emitRoom(room);
    clearTimeout(room.timer);
    room.timer = setTimeout(() => {
      if (room.phase === "defense") { room.phase = "revote"; emitRoom(room); }
    }, 60000);
  });

  socket.on("adminOpenRevote", () => {
    const room = roomBySocket(socket);
    if (!room || room.adminSocket !== socket.id) return fail(socket, "للمدير فقط");
    if (room.phase !== "revote") return fail(socket, "لم تنتهِ المرافعة بعد");
    resetVotes(room); room.phase = "revoteOpen"; emitRoom(room);
  });

  socket.on("castRevote", ({ targetId }) => {
    const room = roomBySocket(socket);
    const voter = room && [...room.players.values()].find(p => p.socketId === socket.id);
    if (!room || room.phase !== "revoteOpen" || !voter?.alive) return fail(socket, "إعادة التصويت غير متاحة");
    if (!room.leaders.includes(targetId)) return fail(socket, "التصويت الفاصل محصور بالمتصدرين");
    room.votes.set(voter.id, targetId);
    room.voteCounts = countsOf(room.votes);
    emitRoom(room);
  });

  socket.on("adminFinalize", () => {
    const room = roomBySocket(socket);
    if (!room || room.adminSocket !== socket.id) return fail(socket, "للمدير فقط");
    if (room.phase !== "revoteOpen") return fail(socket, "لا توجد إعادة تصويت مفتوحة");
    const leaders = leadersOf(countsOf(room.votes));
    if (!leaders.length) return fail(socket, "لا توجد أصوات");
    if (leaders.length > 1) {
      room.leaders = leaders; room.phase = "defense"; room.defenseEndsAt = Date.now() + 60000;
      clearTimeout(room.timer);
      room.timer = setTimeout(() => { if (room.phase === "defense") { room.phase = "revote"; emitRoom(room); } }, 60000);
    } else {
      const eliminated = room.players.get(leaders[0]);
      eliminated.alive = false;
      room.phase = "results";
      room.lastResult = { eliminated: eliminated.name, role: eliminated.role };
      room.voteCounts = countsOf(room.votes);
    }
    emitRoom(room);
  });

  socket.on("adminNextRound", () => {
    const room = roomBySocket(socket);
    if (!room || room.adminSocket !== socket.id) return fail(socket, "للمدير فقط");
    if (room.phase !== "results") return fail(socket, "أنهِ النتيجة أولاً");
    room.round++; room.phase = "ready"; resetVotes(room); emitRoom(room);
  });

  socket.on("disconnect", () => {
    const room = roomBySocket(socket);
    if (!room) return;
    if (room.adminSocket === socket.id) room.adminSocket = null;
    for (const p of room.players.values()) if (p.socketId === socket.id) p.socketId = null;
    emitRoom(room);
  });
});

const port = process.env.PORT || 3001;
httpServer.listen(port, () => console.log(`Mafia server listening on ${port}`));
