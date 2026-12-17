import React, { useEffect, useMemo, useState } from "react";
import { createRoot } from "react-dom/client";
import { io } from "socket.io-client";
import "./style.css";

const URL = import.meta.env.VITE_SERVER_URL || "http://localhost:3001";
const roles = [
  ["doctor","الدكتور",1],["goodSniper","قناص الصالحين",1],["detective","المحقق",1],
  ["mayor","عمدة الصالحين",1],["citizen","المواطن الصالح",0],["godfather","شيخ المافيا",1],
  ["mafiaSniper","قناص المافيا",1],["mafia","المافيا",0]
];
function App(){
  const [socket] = useState(()=>io(URL));
  const [state,setState]=useState(null), [error,setError]=useState("");
  const [adminName,setAdminName]=useState("المدير"), [name,setName]=useState("");
  const [roomCode,setRoomCode]=useState(""), [createdCode,setCreatedCode]=useState("");
  const [counts,setCounts]=useState(Object.fromEntries(roles.map(([k,,fixed])=>[k,fixed?1:0])));
  const [selected,setSelected]=useState("");
  const [isAdmin,setIsAdmin]=useState(false);
  useEffect(()=>{
    socket.on("state",s=>setState(s));
    socket.on("errorMessage",m=>setError(m));
    socket.on("created",d=>{setCreatedCode(d.code);setIsAdmin(true);});
    socket.on("joined",()=>setError(""));
    return ()=>socket.disconnect();
  },[socket]);
  const total=useMemo(()=>Object.values(counts).reduce((a,b)=>a+Number(b||0),0),[counts]);
  const players=state?.players||[];
  const myRole=state?.myRole;
  const send=(event,data={})=>{setError("");socket.emit(event,data);};
  const create=()=>send("createRoom",{adminName});
  const join=()=>send("joinRoom",{code:roomCode,name});
  const start=()=>send("adminStart",{counts:Object.fromEntries(Object.entries(counts).map(([k,v])=>[k,Number(v)]))});
  const phaseNames={lobby:"انتظار اللاعبين",ready:"جاهزة للعب",vote:"التصويت الأول",defense:"المرافعة",revote:"بانتظار إعادة التصويت",revoteOpen:"التصويت الفاصل",results:"النتيجة"};
  return <main>
    <header><div className="logo">M</div><div><h1>مافيا أونلاين</h1><small>اللعبة الجماعية السرية</small></div><span className="live">● مباشر</span></header>
    {error&&<div className="error">{error}</div>}
    {!state ? <section className="grid">
      <article><h2>إنشاء غرفة — المدير</h2><label>اسم المدير</label><input value={adminName} onChange={e=>setAdminName(e.target.value)}/><button onClick={create}>إنشاء غرفة جديدة</button>{createdCode&&<p>رمز الغرفة: <b>{createdCode}</b></p>}</article>
      <article><h2>الانضمام إلى غرفة</h2><label>رمز الغرفة</label><input value={roomCode} onChange={e=>setRoomCode(e.target.value.toUpperCase())}/><label>اسمك داخل اللعبة</label><input value={name} onChange={e=>setName(e.target.value)}/><button onClick={join}>دخول اللعبة</button></article>
    </section>:<>
      <section className="roombar"><b>الغرفة: {state.code}</b><span>الجولة {state.round||0}</span><span>{phaseNames[state.phase]}</span></section>
      <section className="grid">
        <article><h2>اللاعبون ({players.length})</h2>{players.map(p=><div className="player" key={p.id}><span>{p.name}</span><span>{p.alive?"داخل اللعبة":"مستبعد"}</span></div>)}</article>
        <article>
          {myRole&&<div className="rolecard"><small>بطاقتك السرية</small><h2>{myRole.name}</h2><p>{myRole.team==="mafia"?"فريق المافيا":"فريق الصالحين"}</p>{state.mafiaPartners?.length>0&&<p>شركاؤك: {state.mafiaPartners.join("، ")}</p>}</div>}
          {state.phase==="lobby"&&<p>بانتظار المدير لبدء اللعبة.</p>}
          {state.phase==="vote"&&<><h2>التصويت السري</h2><p>اختَر لاعباً. اختيارك لا يظهر للآخرين.</p>{players.filter(p=>p.alive).map(p=><button className="secondary" key={p.id} onClick={()=>send("castVote",{targetId:p.id})}>{p.name}</button>)}</>}
          {state.phase==="defense"&&<div className="timer"><h2>وقت المرافعة</h2><strong>{Math.max(0,Math.ceil((state.defenseEndsAt-Date.now())/1000))} ثانية</strong><p>المتحدثون: {state.leaders.map(id=>players.find(p=>p.id===id)?.name).join("، ")}</p></div>}
          {state.phase==="revote"&&<p>انتهت المرافعة. بانتظار المدير لفتح التصويت الفاصل.</p>}
          {state.phase==="revoteOpen"&&<><h2>التصويت الفاصل</h2>{players.filter(p=>state.leaders.includes(p.id)&&p.alive).map(p=><button className="secondary" key={p.id} onClick={()=>send("castRevote",{targetId:p.id})}>{p.name}</button>)}</>}
          {state.phase==="results"&&<div><h2>انتهت الجولة</h2><p>المدير يقدر يبدأ الجولة التالية.</p></div>}
        </article>
      </section>
      {state.isAdmin&&<article className="admin"><h2>لوحة المدير</h2>
        {state.phase==="lobby"&&<><p>حدد أعداد الشخصيات. الشخصيات الثابتة نسخة واحدة.</p>{roles.map(([key,label,fixed])=><label className="count" key={key}><span>{label}{fixed?" (ثابت)":""}</span><input type="number" min="0" max="500" disabled={!!fixed} value={counts[key]} onChange={e=>setCounts(c=>({...c,[key]:e.target.value}))}/></label>)}<p>مجموع الكروت: <b>{total}</b> / اللاعبين: <b>{players.length}</b></p><button onClick={start}>توزيع الكروت وبدء اللعبة</button></>}
        {state.phase==="ready"&&<button onClick={()=>send("adminOpenVote")}>فتح التصويت</button>}
        {state.phase==="vote"&&<button onClick={()=>send("adminCloseVote")}>إغلاق التصويت وبدء المرافعة</button>}
        {state.phase==="revote"&&<button onClick={()=>send("adminOpenRevote")}>فتح التصويت الفاصل</button>}
        {state.phase==="revoteOpen"&&<button onClick={()=>send("adminFinalize")}>إغلاق التصويت وإعلان النتيجة</button>}
        {state.phase==="results"&&<button onClick={()=>send("adminNextRound")}>الجولة التالية</button>}
        <p className="muted">مجموع الأصوات فقط: {Object.values(state.voteCounts||{}).reduce((a,b)=>a+b,0)}</p>
      </article>}
    </>}
    <footer>نسخة تجريبية أولية • لا تستخدمها لاستضافة عامة قبل تقوية الأمان وإضافة قاعدة بيانات.</footer>
  </main>
}
createRoot(document.getElementById("root")).render(<App/>);
