'use strict';
// Friends, black list, mail and task abandonment through the real registered dispatcher, with two
// players logged in over fake sockets and a disposable SQLite database; no listen or network.
// Usage: node scripts/test-relations-mail.cjs <app with node_modules>
const assert=require('node:assert/strict'), fs=require('node:fs'), os=require('node:os'), path=require('node:path'), crypto=require('node:crypto');
const {Socket}=require('node:net'), {once}=require('node:events');
if(!process.argv[2])throw new Error('Usage: node test-relations-mail.cjs <app>');
const app=path.resolve(process.argv[2]);process.chdir(app);
const load=file=>require(path.join(app,'dist',file));
load('DataBase/loaders/DataLoader');
const {Config}=load('shared/config/ServerConfig'), {ConfigLoader}=load('shared/config/ConfigLoader');
const {ConfigRegistry}=load('shared/config/ConfigRegistry'), {GetGameConfigRegistrations}=load('shared/config/ConfigDefinitions');
const {DatabaseManager}=load('DataBase/DatabaseManager'), {MigrationRunner}=load('DataBase/migrations/MigrationRunner');
const {AccountRepository}=load('DataBase/repositories/Player/AccountRepository');
const {PlayerRepository}=load('DataBase/repositories/Player/PlayerRepository');
const {PlayerManager}=load('GameServer/Game/Player/PlayerManager'), {GameServer}=load('GameServer/GameServer');
const {SkillEffectsConfig}=load('shared/config/game/SkillEffectsConfig');
const {Handlers}=load('shared/decorators/Opcode');
const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'relations-mail-')),db=DatabaseManager.Instance;
let server,manager;const sockets=[],players=[],intervals=[];
const originalSetInterval=global.setInterval;
global.setInterval=(...args)=>{const timer=originalSetInterval(...args);intervals.push(timer);return timer;};
const INFORM=8001,FRIEND_ADD=2151,FRIEND_ANSWER=2152,FRIEND_REMOVE=2153,BLACK_ADD=2154,BLACK_REMOVE=2155,GET_RELATION_LIST=2150;
const MAIL_GET_CONTENT=2753,MAIL_SET_READED=2754,MAIL_DELETE=2755,MAIL_DEL_ALL=2756,DELETE_TASK=2205;
function connect(port){
  const socket=new Socket();Object.defineProperty(socket,'remoteAddress',{value:'127.0.0.1'});Object.defineProperty(socket,'remotePort',{value:port});
  sockets.push(socket);server._server.emit('connection',socket);
  return server._sessionManager.GetSession(`127.0.0.1:${port}`);
}
async function close(session){const closed=once(session.Socket,'close');session.Socket.destroy();await closed;await Promise.all([...server._logouts]);}
async function login(session,uid,nick){
  const player=await manager.CreatePlayer(session,uid,nick);players.push(player);player.sent=[];
  player.SendPacket=async packet=>player.sent.push({cmd:packet.getCmdId(),result:packet.getResult(),body:packet.serialize(player.ClientProtocol)});
  return player;
}
async function account(name){
  const accounts=new AccountRepository();
  const uid=await accounts.CreateAccount(name+'-'+crypto.randomBytes(6).toString('hex')+'@example.invalid',crypto.createHash('md5').update('FixtureOnly').digest('hex'));
  await new PlayerRepository().CreatePlayer(uid,name,0x3399cc);await accounts.UpdateRoleCreated(uid,true);return uid;
}
const u32=(...values)=>{const body=Buffer.alloc(values.length*4);values.forEach((value,index)=>body.writeUInt32BE(value,index*4));return body;};
const send=(session,uid,cmd,body)=>server.ProcessPacket(session,{CmdID:cmd,UserID:uid},body);
const informs=player=>player.sent.filter(packet=>packet.cmd===INFORM).map(packet=>({
  type:packet.body.readUInt32BE(0),from:packet.body.readUInt32BE(4),nick:packet.body.subarray(8,24).toString('utf8').replace(/\0+$/,''),
  accept:packet.body.readUInt32BE(24),length:packet.body.length}));
// What SQLite holds right after a reply: friend changes must not stay only in memory.
const saved=async uid=>{
  const [row]=await DatabaseManager.Instance.Query('SELECT friend_list, black_list, send_apply_list, receive_apply_list FROM player_friends WHERE owner_id=?',[uid]);
  return {friends:JSON.parse(row.friend_list),black:JSON.parse(row.black_list),sent:JSON.parse(row.send_apply_list),received:JSON.parse(row.receive_apply_list)};
};
(async()=>{
  ConfigLoader.Instance._configDir=path.join(app,'config');ConfigLoader.Instance.Reload();
  Config.Config.database={type:'sqlite',path:path.join(tmp,'test.sqlite')};
  ConfigRegistry.Instance.RegisterBatch(GetGameConfigRegistrations());await ConfigRegistry.Instance.Initialize();await SkillEffectsConfig.Instance.Load();await db.Initialize();
  const migrations=new MigrationRunner();await migrations.initMigrationTable();await migrations.RunAll();
  const results=[];
  for(const cmd of [2151,2152,2153,2154,2155,2753,2754,2755,2756,2205,2421,2602,2901,2106])assert.ok(Handlers.GetAll().has(cmd),'handler registered: '+cmd);
  for(const cmd of [2158,2159])assert.ok(!Handlers.GetAll().has(cmd),'follow-request commands are not friend lists: '+cmd);
  results.push('Handlers registered for 2151-2155, 2753-2756, 2205, 2421, 2602, 2901 and 2106; 2158/2159 left free');
  server=new GameServer();manager=PlayerManager.GetInstance();
  const uidA=await account('Alpha'),uidB=await account('Beta');
  const sa=connect(43001),a=await login(sa,uidA,'Alpha');
  let sb=connect(43002),b=await login(sb,uidB,'Beta');

  await send(sa,uidA,FRIEND_ADD,u32(999999));
  assert.equal(a.sent.at(-1).result,5001,'unknown player is rejected');
  assert.equal(a.FriendManager.FriendData.SendApplyList.length,0);
  await send(sa,uidA,FRIEND_ADD,u32(uidB));
  assert.equal(a.sent.at(-1).cmd,FRIEND_ADD);assert.equal(a.sent.at(-1).result,0);
  assert.deepEqual(informs(b),[{type:FRIEND_ADD,from:uidA,nick:'Alpha',accept:0,length:104}],'request reaches the online target');
  assert.deepEqual((await saved(uidA)).sent,[uidB]);assert.deepEqual((await saved(uidB)).received,[uidA],'request is saved before the reply');
  await send(sb,uidB,FRIEND_ANSWER,u32(uidA,1));
  assert.deepEqual(informs(a).at(-1),{type:FRIEND_ANSWER,from:uidB,nick:'Beta',accept:1,length:104},'acceptance reaches the requester');
  assert.ok(a.FriendManager.FriendData.FriendList.includes(uidB)&&b.FriendManager.FriendData.FriendList.includes(uidA));
  assert.equal(b.FriendManager.FriendData.ReceiveApplyList.length,0);
  assert.deepEqual(await saved(uidA),{friends:[uidB],black:[],sent:[],received:[]});
  assert.deepEqual(await saved(uidB),{friends:[uidA],black:[],sent:[],received:[]},'acceptance is saved for both players');
  results.push('Request and acceptance are pushed as native INFORM packets and both friend lists change');

  await send(sa,uidA,BLACK_ADD,u32(uidB));
  assert.equal(a.sent.at(-1).cmd,BLACK_ADD);assert.equal(a.sent.at(-1).body.readUInt32BE(0),uidB,'black-list reply carries the user');
  assert.ok(!a.FriendManager.FriendData.FriendList.includes(uidB)&&!b.FriendManager.FriendData.FriendList.includes(uidA));
  assert.ok(a.FriendManager.FriendData.BlackList.includes(uidB));
  assert.deepEqual(await saved(uidA),{friends:[],black:[uidB],sent:[],received:[]});
  assert.deepEqual((await saved(uidB)).friends,[],'black-listing is saved for both players');
  b.sent.length=0;await send(sb,uidB,FRIEND_ADD,u32(uidA));
  assert.equal(informs(a).filter(inform=>inform.from===uidB&&inform.type===FRIEND_ADD).length,0,'blocked player cannot reach the requester');
  await send(sa,uidA,BLACK_REMOVE,u32(uidB));
  assert.equal(a.sent.at(-1).cmd,BLACK_REMOVE);assert.ok(!a.FriendManager.FriendData.BlackList.includes(uidB));
  assert.deepEqual((await saved(uidA)).black,[],'black-list removal is saved');
  results.push('Black-listing removes the friendship both ways, replies with the user id, and blocks new requests');

  await close(sb);
  a.sent.length=0;await send(sa,uidA,FRIEND_ADD,u32(uidB));
  assert.equal(a.sent.at(-1).result,0);
  // Beta is offline and its friend data is now cached; a second request used to change only memory.
  const uidC=await account('Gamma'),sc=connect(43004),c=await login(sc,uidC,'Gamma');
  await send(sc,uidC,FRIEND_ADD,u32(uidB));
  assert.equal(c.sent.at(-1).result,0);
  assert.deepEqual((await saved(uidB)).received,[uidA,uidC],'requests to an offline, cached player are saved');
  sb=connect(43003);b=await login(sb,uidB,'Beta');
  await send(sb,uidB,GET_RELATION_LIST,Buffer.alloc(0));
  const relation=b.sent.findIndex(packet=>packet.cmd===GET_RELATION_LIST);
  assert.ok(relation>=0);
  assert.ok(informs(b).some(inform=>inform.type===FRIEND_ADD&&inform.from===uidA),'offline request is delivered after the relation list');
  assert.ok(informs(b).some(inform=>inform.type===FRIEND_ADD&&inform.from===uidC));
  assert.ok(b.sent.findIndex(packet=>packet.cmd===INFORM)>relation);
  await send(sb,uidB,FRIEND_ANSWER,u32(uidA,0));
  assert.deepEqual(informs(a).at(-1),{type:FRIEND_ANSWER,from:uidB,nick:'Beta',accept:0,length:104},'refusal reaches the requester');
  assert.ok(!a.FriendManager.FriendData.FriendList.includes(uidB));
  assert.equal(a.FriendManager.FriendData.SendApplyList.length,0);
  assert.deepEqual((await saved(uidA)).sent,[],'refusal is saved for the requester');
  // Gamma goes offline; Alpha's request loads Gamma into the cache, then Beta accepts and removes Gamma.
  await send(sb,uidB,FRIEND_ANSWER,u32(uidC,1));
  await close(sc);
  await send(sa,uidA,FRIEND_ADD,u32(uidC));
  assert.deepEqual((await saved(uidC)).friends,[uidB]);
  await send(sb,uidB,FRIEND_REMOVE,u32(uidC));
  assert.deepEqual((await saved(uidC)).friends,[],'removal reaches an offline, cached player in SQLite');
  assert.deepEqual((await saved(uidC)).received,[uidA]);
  assert.deepEqual((await saved(uidB)).friends,[]);
  await send(sa,uidA,FRIEND_REMOVE,u32(uidB));
  assert.equal(a.sent.at(-1).cmd,FRIEND_REMOVE);assert.equal(a.sent.at(-1).result,0,'removal always answers so the client can update');
  results.push('Offline requests are delivered after the relation list on next login; refusal is reported');
  results.push('Every friend change is in SQLite before the reply, including for offline players already in the cache');

  const mails=a.MailManager.MailData;
  mails.AddMail({id:11,mailType:3,sendTime:1700000000,senderId:uidB,senderNick:'Beta',title:'t',content:'你好，赛尔！',isRead:false,hasAttachment:false,isClaimed:false});
  mails.AddMail({id:12,mailType:3,sendTime:1700000001,senderId:0,senderNick:'系统',title:'t',content:'b',isRead:false,hasAttachment:false,isClaimed:false});
  mails.AddMail({id:13,mailType:3,sendTime:1700000002,senderId:0,senderNick:'系统',title:'t',content:'c',isRead:false,hasAttachment:true,isClaimed:false});
  await send(sa,uidA,MAIL_GET_CONTENT,u32(11));
  const content=a.sent.at(-1).body,text=Buffer.from('你好，赛尔！');
  assert.equal(a.sent.at(-1).cmd,MAIL_GET_CONTENT);
  assert.deepEqual([content.readUInt32BE(0),content.readUInt32BE(4),content.readUInt32BE(8),content.readUInt32BE(12)],[11,3,1700000000,uidB]);
  assert.equal(content.subarray(16,32).toString('utf8').replace(/\0+$/,''),'Beta');
  assert.equal(content.readUInt32BE(32),1);assert.equal(content.readUInt32BE(36),text.length);
  assert.ok(content.subarray(40).equals(text));assert.equal(mails.GetMail(11).isRead,true);
  await send(sa,uidA,MAIL_SET_READED,u32(2,12,13));
  assert.ok(mails.GetMail(12).isRead&&mails.GetMail(13).isRead);
  await send(sa,uidA,MAIL_DELETE,u32(2,11,13));
  assert.equal(a.sent.at(-1).cmd,MAIL_DELETE);
  assert.deepEqual(mails.MailList.map(mail=>mail.id),[12,13],'mail with an unclaimed attachment is kept');
  await send(sa,uidA,MAIL_DEL_ALL,Buffer.alloc(0));
  assert.deepEqual(mails.MailList.map(mail=>mail.id),[13]);
  const [savedMail]=await db.Query('SELECT mail_list FROM player_mails WHERE owner_id=?',[uidA]).catch(()=>[]);
  if(savedMail)assert.deepEqual(JSON.parse(savedMail.mail_list).map(mail=>mail.id),[13]);
  results.push('Mail content uses the native layout; read, delete and delete-all take id lists and keep unclaimed attachments');

  await a.TaskManager.AcceptTask(25);
  assert.ok(a.TaskManager.TaskData.IsTaskAccepted(25));
  await send(sa,uidA,DELETE_TASK,u32(25));
  assert.equal(a.sent.at(-1).cmd,DELETE_TASK);assert.equal(a.sent.at(-1).result,0);assert.equal(a.sent.at(-1).body.readUInt32BE(0),25);
  assert.ok(!a.TaskManager.TaskData.IsTaskAccepted(25));
  const [savedTasks]=await db.Query('SELECT task_list FROM player_tasks WHERE owner_id=?',[uidA]);
  assert.equal(JSON.parse(savedTasks.task_list)['25'],undefined);
  await send(sa,uidA,DELETE_TASK,u32(25));
  assert.equal(a.sent.at(-1).result,5001,'a task that is not active cannot be abandoned');
  await a.TaskManager.AcceptTask(25);
  results.push('Abandoning a normal task clears its record in memory and SQLite; inactive tasks are rejected');

  await close(sa);await close(sb);
  console.log('RELATIONS_MAIL='+JSON.stringify({passed:results.length,results},null,2));
})().catch(error=>{console.error(error);process.exitCode=1;}).finally(async()=>{
  for(const socket of sockets)if(!socket.destroyed)socket.destroy();
  if(server){await Promise.allSettled([...server._logouts]);server._registerManager.Cleanup();}
  await new Promise(resolve=>setTimeout(resolve,250)); // let 100 ms autosaves of cached offline players finish before the DB closes
  for(const p of players)for(const data of [p.Data,p.ItemManager?.ItemData,p.PetManager?.PetData,p.TaskManager?.TaskData,p.FriendManager?.FriendData,p.MailManager?.MailData])clearTimeout(data?._saveTimer);
  for(const timer of intervals)clearInterval(timer);global.setInterval=originalSetInterval;
  await db.Shutdown();fs.rmSync(tmp,{recursive:true,force:true});
});
