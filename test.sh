export DB_FILE=/tmp/t$$.db ADMIN_PASSWORD=test-admin-pass PORT=3999
node server.js & S=$!; sleep 1
node -e '
const c=async(p,t,b)=>{const r=await fetch("http://localhost:3999/"+p,{method:b?"POST":"GET",headers:{Authorization:"Bearer "+t},body:b&&JSON.stringify(b)});return[r.status,p?await r.json():await r.text()]};
const ok=(x,m)=>{console.log((x?"PASS ":"FAIL ")+m);if(!x)process.exitCode=1};
(async()=>{const reg=async(role,phone,e={})=>(await c("api/register","",{role,phone,name:role,pass:"password123",...e}))[1].token;
const A=(await c("api/login","",{role:"admin",phone:"admin",pass:"test-admin-pass"}))[1].token;
const C=await reg("customer","9000000001"),R=await reg("restaurant","9000000002",{km:2}),P=await reg("partner","9000000003",{vehicle:"Cycle"});
const rid=(await c("api/state",R))[1].me;await c("api/act",A,{a:"ok",id:rid});
const m=(await c("api/act",R,{a:"dish",name:"Thali",price:100,veg:1}))[1].users.find(u=>u.id==rid).menu[0].id;
let s=(await c("api/act",C,{a:"place",rid,cart:{[m]:2},address:"Test road"}))[1];const id=s.orders[0].id;ok(s.orders[0].total==230,"server computes total");
ok((await c("api/act",C,{a:"set",id:id+":Delivered"}))[0]==409,"customer cannot mark delivered");
ok((await c("api/act",C,{a:"ok",id:rid}))[0]==403,"customer cannot use admin action");
for(const y of["Preparing","Ready"])await c("api/act",R,{a:"set",id:id+":"+y});
await c("api/act",P,{a:"take",id});for(const y of["Picked up","Delivered"])await c("api/act",P,{a:"set",id:id+":"+y});
ok((await c("api/state",C))[1].orders[0].status=="Delivered","full order flow");
ok((await c("api/state","bad"))[0]==401,"bad token rejected");ok((await c("",""))[1].includes("Fuddo"),"page served")})()'
kill $S
