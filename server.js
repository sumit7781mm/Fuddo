const http=require('http'),fs=require('fs'),crypto=require('crypto'),{DatabaseSync}=require('node:sqlite');
const db=new DatabaseSync(process.env.DB_FILE||'tiffingo.db');
db.exec(`CREATE TABLE IF NOT EXISTS users(id INTEGER PRIMARY KEY,role TEXT,phone TEXT,hash TEXT,data TEXT,UNIQUE(role,phone));
CREATE TABLE IF NOT EXISTS orders(id INTEGER PRIMARY KEY,data TEXT);
CREATE TABLE IF NOT EXISTS sessions(token TEXT PRIMARY KEY,uid INTEGER,exp INTEGER)`);
const run=(s,...a)=>db.prepare(s).run(...a),all=(s,...a)=>db.prepare(s).all(...a),one=(s,...a)=>db.prepare(s).get(...a);
const sha=t=>crypto.createHash('sha256').update(t).digest('hex');
const hash=(p,salt=crypto.randomBytes(16).toString('hex'))=>salt+':'+crypto.scryptSync(p,salt,32).toString('hex');
const toUser=r=>r&&{...JSON.parse(r.data),id:r.id,role:r.role,phone:r.phone};
const getUser=id=>toUser(one('SELECT * FROM users WHERE id=?',id));
const orders=()=>all('SELECT * FROM orders').map(r=>({...JSON.parse(r.data),id:r.id}));
const putUser=({id,role,phone,...d})=>run('UPDATE users SET data=? WHERE id=?',JSON.stringify(d),id);
const putOrder=({id,...d})=>run('UPDATE orders SET data=? WHERE id=?',JSON.stringify(d),id);
function fail(m,code=400){throw Object.assign(Error(m),{code})}
const text=(v,max=80)=>{v=String(v??'').trim();return v&&v.length<=max?v:fail('Fill in every field (not too long).')};
const num=(v,max)=>{v=Number(v);return v>0&&v<=max?v:fail('Enter a number between 1 and '+max+'.')};
const VEH=['Cycle','Scooter','Bike'];

const ap=process.env.ADMIN_PASSWORD;
if(!one("SELECT 1 FROM users WHERE role='admin'")){
 if(!ap||ap.length<10){console.error('Set ADMIN_PASSWORD (10+ characters) for the first start.');process.exit(1)}
 run("INSERT INTO users(role,phone,hash,data) VALUES('admin','admin',?,?)",hash(ap),'{"name":"Admin"}')}

const tries=new Map();
function session(uid){const t=crypto.randomBytes(32).toString('hex');run('INSERT INTO sessions VALUES(?,?,?)',sha(t),uid,Date.now()+7*864e5);return{token:t}}
function register(b){
 if(!['customer','restaurant','partner'].includes(b.role))fail('Unknown account type.');
 if(!/^\d{10}$/.test(b.phone))fail('Enter a 10 digit phone number.');
 if(String(b.pass).length<8)fail('Password needs at least 8 characters.');
 const d={name:text(b.name)};
 if(b.role=='partner')d.vehicle=VEH.includes(b.vehicle)?b.vehicle:fail('Choose a vehicle.');
 if(b.role=='restaurant')Object.assign(d,{km:num(b.km,30),open:true,ok:false,menu:[]});
 if(one('SELECT 1 FROM users WHERE role=? AND phone=?',b.role,b.phone))fail('Number already registered. Log in instead.');
 return session(Number(run('INSERT INTO users(role,phone,hash,data) VALUES(?,?,?,?)',b.role,b.phone,hash(String(b.pass)),JSON.stringify(d)).lastInsertRowid))}
function login(b){
 const key=b.role+b.phone,now=Date.now(),t=tries.get(key)||{n:0,at:now};
 if(now-t.at>9e5){t.n=0;t.at=now}
 if(++t.n>8)fail('Too many attempts. Try again in 15 minutes.',429);tries.set(key,t);
 const r=one('SELECT * FROM users WHERE role=? AND phone=?',String(b.role),String(b.phone));
 if(!r||!crypto.timingSafeEqual(Buffer.from(hash(String(b.pass),r.hash.split(':')[0])),Buffer.from(r.hash)))fail('Wrong phone or password.',401);
 if(toUser(r).blocked)fail('This account is blocked.',403);
 tries.delete(key);return session(r.id)}

function state(u){
 const every=orders(),users=all('SELECT * FROM users').map(toUser);
 let os=every.filter(o=>u.role=='admin'||o.cid==u.id&&u.role=='customer'||o.rid==u.id&&u.role=='restaurant'||u.role=='partner'&&(o.pid==u.id||!o.pid&&o.status=='Ready'&&(u.vehicle!='Cycle'||o.km<=5)));
 if(u.role=='partner')os=os.map(o=>o.pid?o:{...o,address:'Address shown after you accept'});
 const ids=new Set([u.id,...os.flatMap(o=>[o.cid,o.rid,o.pid])]);
 const seen=users.filter(x=>u.role=='admin'||ids.has(x.id)||u.role=='customer'&&x.role=='restaurant'&&x.ok&&!x.blocked).map(x=>{
  const s=every.filter(o=>o.rid==x.id&&o.stars);
  const pub={id:x.id,role:x.role,name:x.name,km:x.km,open:x.open,ok:x.ok,menu:x.menu,vehicle:x.vehicle,rating:s.length?(s.reduce((a,o)=>a+o.stars,0)/s.length).toFixed(1):0};
  return u.role=='admin'||x.id==u.id?{...x,...pub}:x.role=='partner'?{...pub,phone:x.phone}:pub});
 return{me:u.id,users:seen,orders:os}}

function act(u,b){
 const is=r=>u.role==r||fail('Not allowed.',403);
 const order=id=>orders().find(o=>o.id==id)||fail('Order not found.',404);
 const a=b.a,[x,y]=String(b.id).split(':');
 if(a=='place'){is('customer');const r=getUser(b.rid);
  if(!r||r.role!='restaurant'||!r.ok||!r.open||r.blocked)fail('Restaurant is not taking orders.');
  const items=r.menu.filter(m=>b.cart?.[m.id]).map(m=>({name:m.name,price:m.price,qty:Math.floor(num(b.cart[m.id],20))||1}));
  if(!items.length)fail('Your cart is empty.');
  const fee=20+r.km*5,o={cid:u.id,rid:r.id,items,km:r.km,fee,total:fee+items.reduce((s,i)=>s+i.price*i.qty,0),address:text(b.address,250),pay:'Cash on delivery',status:'Placed'};
  run('INSERT INTO orders(data) VALUES(?)',JSON.stringify(o))}
 else if(a=='set'){const o=order(x),mine={customer:o.cid,restaurant:o.rid,partner:o.pid}[u.role]==u.id;
  const ok={customer:{Placed:['Cancelled']},restaurant:{Placed:['Preparing','Rejected'],Preparing:['Ready']},partner:{Ready:['Picked up'],'Picked up':['Delivered']},admin:{Placed:['Cancelled'],Preparing:['Cancelled'],Ready:['Cancelled']}}[u.role][o.status];
  if(!(mine||u.role=='admin')||!ok?.includes(y))fail('This order has changed. Please check again.',409);
  o.status=y;putOrder(o)}
 else if(a=='take'){is('partner');const o=order(x);
  if(o.pid||o.status!='Ready'||u.vehicle=='Cycle'&&o.km>5)fail('Order is no longer available.',409);
  if(orders().some(p=>p.pid==u.id&&['Ready','Picked up'].includes(p.status)))fail('Finish your current delivery first.');
  o.pid=u.id;putOrder(o)}
 else if(a=='rate'){is('customer');const o=order(x);if(o.cid!=u.id||o.status!='Delivered'||o.stars||![1,2,3,4,5].includes(+y))fail('Cannot rate this order.');o.stars=+y;putOrder(o)}
 else if(a=='vehicle'){is('partner');u.vehicle=VEH.includes(b.id)?b.id:fail('Choose a vehicle.');putUser(u)}
 else if(a=='toggle'){is('restaurant');u.open=!u.open;putUser(u)}
 else if(a=='dish'){is('restaurant');u.menu.push({id:Date.now(),name:text(b.name),price:num(b.price,10000),veg:!!b.veg});putUser(u)}
 else if(a=='del'){is('restaurant');u.menu=u.menu.filter(m=>m.id!=x);putUser(u)}
 else if(a=='ok'||a=='block'){is('admin');const t=getUser(x);if(!t||t.role=='admin')fail('Account not found.');
  if(a=='ok')t.ok=true;else t.blocked=!t.blocked;putUser(t)}
 else fail('Unknown action.')}

http.createServer((req,res)=>{
 const send=(code,body,type='application/json')=>{res.writeHead(code,{'Content-Type':type,'X-Content-Type-Options':'nosniff','X-Frame-Options':'DENY','Cache-Control':'no-store'});res.end(type=='application/json'?JSON.stringify(body):body)};
 if(req.method=='GET'&&req.url=='/')return send(200,fs.readFileSync(__dirname+'/public/index.html'),'text/html; charset=utf-8');
 let raw='';req.on('data',c=>{raw+=c;if(raw.length>1e4)req.destroy()});
 req.on('end',()=>{try{
  const b=raw?JSON.parse(raw):{},p=req.method+' '+req.url;
  if(p=='POST /api/register')return send(200,register(b));
  if(p=='POST /api/login')return send(200,login(b));
  const t=sha((req.headers.authorization||'').slice(7)),s=one('SELECT uid FROM sessions WHERE token=? AND exp>?',t,Date.now()),u=s&&getUser(s.uid);
  if(!u||u.blocked)fail('Please log in.',401);
  if(p=='GET /api/state')return send(200,state(u));
  if(p=='POST /api/logout'){run('DELETE FROM sessions WHERE token=?',t);return send(200,{})}
  if(p=='POST /api/act'){act(u,b);return send(200,state(getUser(u.id)))}
  fail('Not found.',404)
 }catch(e){if(!e.code||typeof e.code!='number')console.error(e);send(typeof e.code=='number'?e.code:500,{error:typeof e.code=='number'?e.message:'Server error.'})}})
}).listen(process.env.PORT||3000,()=>console.log('Fuddo running on port '+(process.env.PORT||3000)));
