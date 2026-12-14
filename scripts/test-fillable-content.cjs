'use strict';
// Checks the content filled from client data (docs/FILLED_CONTENT.md) against a disposable SQLite database.
// Usage: node scripts/test-fillable-content.cjs <app>   (app = a copy of deploy/baseline/app with node_modules)
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
if (!process.argv[2]) throw new Error('Usage: node test-fillable-content.cjs <app>');
const app = path.resolve(process.argv[2]); process.chdir(app);
const load = file => require(path.join(app, 'dist', file));
load('DataBase/loaders/DataLoader');
const { Logger, LogLevel } = load('shared/utils/Logger'); Logger.SetMinLevel(LogLevel.Error);
const { Config } = load('shared/config/ServerConfig');
const { ConfigLoader } = load('shared/config/ConfigLoader');
const { ConfigRegistry } = load('shared/config/ConfigRegistry');
const { ConfigKeys, ConfigPaths, ConfigType } = load('shared/config/ConfigDefinitions');
const { DatabaseManager } = load('DataBase/DatabaseManager');
const { DatabaseHelper } = load('DataBase/DatabaseHelper');
const { DataCache } = load('DataBase/cache/DataCache');
const { PlayerData } = load('DataBase/models/PlayerData');
const { TaskData, TaskStatus } = load('DataBase/models/TaskData');
const { PlayerInstance } = load('GameServer/Game/Player/PlayerInstance');
const { ItemManager } = load('GameServer/Game/Item/ItemManager');
const { TaskManager } = load('GameServer/Game/Task/TaskManager');
const { GachaManager } = load('GameServer/Game/Gacha/GachaManager');
const { PetManager } = load('GameServer/Game/Pet/PetManager');
const { GameEventBus } = load('GameServer/Game/Event/GameEventBus');
const { CompleteTaskHandler } = load('GameServer/Server/Packet/Recv/Task/CompleteTaskHandler');
const { createDefaultPlayerInfo } = load('shared/models/PlayerModel');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kose-fillable-'));
const db = DatabaseManager.Instance, helper = DatabaseHelper.Instance, players = [];
let uid = 431000;

// Expected rewards, each taken from the client (TaskClass_N alerts and the 任务档案 outPut text).
const QUESTS = [
  { id: 3, param: 1, coins: 2000, exp: 0, gain: [] },
  { id: 25, param: 1, coins: 0, exp: 0, gain: [[400501, 10]] },
  { id: 79, param: 1, coins: 2000, exp: 3000, gain: [] },
  { id: 81, param: 1, coins: 1000, exp: 1000, gain: [] },
  { id: 83, param: 1, coins: 1000, exp: 1000, gain: [] },
  { id: 84, param: 1, coins: 2000, exp: 2000, gain: [] },
  { id: 89, param: 1, coins: 1000, exp: 500, gain: [], stages: 3, tower: true },
  { id: 98, param: 1, coins: 1000, exp: 2000, gain: [], stages: 6 },
  { id: 133, param: 1, coins: 2000, exp: 2000, gain: [], pet: [381, 1] },
  { id: 300, param: 0, coins: 0, exp: 0, gain: [[400150, 1]] },
];

async function fixture(taskId, { stages = 0, items = [], mapID = 1, tower = false } = {}) {
  const id = ++uid, now = Math.floor(Date.now() / 1000);
  await db.Execute('INSERT INTO players VALUES (?,100,7,123,0,0)', [id]);
  const tasks = { [taskId]: { taskId, status: TaskStatus.ACCEPTED, acceptTime: now, completeTime: 0 } };
  const buffers = stages ? { [taskId]: { xinBytes: Array.from({ length: stages }, (_, i) => (i < stages - 1 ? 1 : 0)) } } : {};
  await db.Execute('INSERT INTO player_tasks VALUES (?,?,?)', [id, JSON.stringify(tasks), JSON.stringify(buffers)]);
  const player = Object.create(PlayerInstance.prototype), packets = [];
  const info = Object.assign(createDefaultPlayerInfo(id, 'Fill'), { coins: 100, gold: 7, allocatableExp: 123, mapID });
  if (tower) info.maxFreshStage = 10;
  Object.assign(player, { Uid: id, Data: new PlayerData(info), EventBus: new GameEventBus(),
    SendPacket: async packet => packets.push({ command: packet.getCmdId(), result: packet.getResult(), body: packet.serialize('xin-20261013') }) });
  if (tower) player.Data.maxFreshStage = 10;
  player._session = { Socket: { destroyed: false }, Player: player };
  player.ItemManager = new ItemManager(player); await player.ItemManager.Initialize();
  player.PetManager = new PetManager(player); await player.PetManager.Initialize();
  player.ItemManager.ItemData.ItemList = items.map(([itemId, count]) => ({ itemId, count, expireTime: 0x057E40 }));
  await helper.SaveItemData(player.ItemManager.ItemData, true);
  const [row] = await db.Query('SELECT owner_id,task_list,task_buffers FROM player_tasks WHERE owner_id=?', [id]);
  player.TaskManager = new TaskManager(player); player.TaskManager.TaskData = TaskData.FromRow(row);
  player.packets = packets; players.push(player);
  return player;
}
async function complete(player, taskId, param) {
  const body = Buffer.alloc(8); body.writeUInt32BE(taskId, 0); body.writeUInt32BE(param, 4);
  const n = player.packets.length;
  await new CompleteTaskHandler().Handle(player.Session, {}, body);
  assert.equal(player.packets.length, n + 1);
  return player.packets.at(-1);
}
async function state(player, taskId) {
  const [wallet] = await db.Query('SELECT coins,gold,allocatable_exp FROM players WHERE user_id=?', [player.Uid]);
  const [tasks] = await db.Query('SELECT task_list FROM player_tasks WHERE owner_id=?', [player.Uid]);
  const [inventory] = await db.Query('SELECT item_list FROM player_items WHERE owner_id=?', [player.Uid]);
  return { wallet, status: JSON.parse(tasks.task_list)[taskId].status, items: JSON.parse(inventory.item_list) };
}
const count = (items, itemId) => items.find(item => item.itemId === itemId)?.count ?? 0;

(async () => {
  ConfigLoader.Instance._configDir = path.join(app, 'config'); ConfigLoader.Instance.Reload();
  Config.Config.database = { type: 'sqlite', path: path.join(tmp, 'fill.sqlite') }; Config.Game.clientProtocol = 'xin-20261013';
  const { ConfigTypes } = load('shared/config/ConfigDefinitions');
  for (const key of [ConfigKeys.ITEM_CONFIG, ConfigKeys.PET_CONFIG, ConfigKeys.SKILL_CONFIG, ConfigKeys.GACHA_REWARDS])
    ConfigRegistry.Instance.Register(key, ConfigPaths[key], ConfigTypes[key]);
  await ConfigRegistry.Instance.Initialize(); await db.Initialize();
  await db.Execute('CREATE TABLE players(user_id INTEGER PRIMARY KEY,coins INTEGER NOT NULL,gold INTEGER NOT NULL,allocatable_exp INTEGER NOT NULL,pet_all_num INTEGER NOT NULL,pet_max_lev INTEGER NOT NULL)');
  await db.Execute(new (load('DataBase/migrations/scripts/012_fix_all_tables').Migration012FixAllTables)().upSQLite().find(sql => sql.startsWith('CREATE TABLE IF NOT EXISTS player_pets')));
  await db.Execute("CREATE TABLE player_tasks(owner_id INTEGER PRIMARY KEY,task_list TEXT NOT NULL DEFAULT '{}',task_buffers TEXT NOT NULL DEFAULT '{}')");
  for (const sql of new (load('DataBase/migrations/scripts/006_create_items').Migration006CreateItems)().upSQLite()) await db.Execute(sql);
  const { GameConfig } = load('shared/config/game/GameConfig');

  // 1. The gacha handler (CMD 3201) is registered and its prize pool is the configured 16 real items.
  load('GameServer/Server/Packet/Recv');
  const { Handlers } = load('shared/decorators');
  assert.equal(Handlers.Get(3201)?.name, 'GachaHandler', 'CMD 3201 must have a handler');
  const { GachaConfig } = load('shared/config/game/GachaConfig');
  const pool = GachaConfig.Instance.Rewards;
  assert.equal(pool.length, 16); assert.equal(GachaConfig.Instance.TotalWeight, 80);
  assert.ok(pool.every(r => GameConfig.GetItemById(r.itemID)), 'every prize must exist in the item list');
  assert.ok(!pool.some(r => r.itemID >= 490001 && r.itemID <= 490003));
  const gambler = await fixture(25, { items: [[400501, 2]], mapID: 103 });
  gambler.GachaManager = new GachaManager(gambler);
  const { GachaHandler } = load('GameServer/Server/Packet/Recv/Gacha/GachaHandler');
  const one = Buffer.alloc(4); one.writeUInt32BE(1);
  await new GachaHandler().Handle(gambler.Session, {}, one);
  const draw = gambler.packets.at(-1);
  assert.equal(draw.command, 3201); assert.equal(draw.result, 0);
  assert.equal(draw.body.readUInt32BE(12), 1, 'one prize kind');
  assert.equal(gambler.ItemManager.GetItemCount(400501), 1, 'one ticket used');
  assert.ok(pool.some(r => r.itemID === draw.body.readUInt32BE(16)));
  console.log('gacha: handler registered, pool 16 items / weight 80, one draw used one ticket');

  // 2. Quest rewards.
  for (const quest of QUESTS) {
    const player = await fixture(quest.id, { stages: quest.stages, tower: quest.tower });
    const packet = await complete(player, quest.id, quest.param);
    assert.equal(packet.result, 0, `quest ${quest.id} must complete`);
    const after = await state(player, quest.id);
    assert.equal(after.status, TaskStatus.COMPLETED);
    assert.deepEqual(after.wallet, { coins: 100 + quest.coins, gold: 7, allocatable_exp: 123 + quest.exp }, `quest ${quest.id} wallet`);
    for (const [itemId, n] of quest.gain) assert.equal(count(after.items, itemId), n, `quest ${quest.id} item ${itemId}`);
    if (quest.pet) {
      const [row] = await db.Query('SELECT pet_list FROM player_pets WHERE owner_id=?', [player.Uid]);
      assert.ok(JSON.parse(row.pet_list).some(pet => pet.petId === quest.pet[0] && pet.level === quest.pet[1]), `quest ${quest.id} pet`);
    }
    console.log(`quest ${quest.id}: +${quest.coins} 赛尔豆, +${quest.exp} 积累经验${quest.gain.map(([i, n]) => `, ${i}×${n}`).join('')}`);
  }
  // 谱尼的精元 has Max 1: a player who already holds one is refused and nothing changes.
  const holder = await fixture(300, { items: [[400150, 1]] }), before = await state(holder, 300);
  assert.equal(count(before.items, 400150), 1);
  assert.notEqual((await complete(holder, 300, 0)).result, 0);
  assert.deepEqual(await state(holder, 300), before);
  console.log('quest 300: refused when the essence (Max 1) is already held');
  // 463 斯诺星的米鲁: the client accepts and completes it with the normal task commands (MapProcess_51).
  const milu = await fixture(25, { mapID: 51 });
  await db.Execute("UPDATE player_tasks SET task_list='{}' WHERE owner_id=?", [milu.Uid]);
  milu.TaskManager.TaskData = TaskData.FromRow((await db.Query('SELECT owner_id,task_list,task_buffers FROM player_tasks WHERE owner_id=?', [milu.Uid]))[0]);
  await milu.TaskManager.AcceptTask(463);
  assert.equal((await complete(milu, 463, 0)).result, 0, '463 must complete');
  const [miluPets] = await db.Query('SELECT pet_list FROM player_pets WHERE owner_id=?', [milu.Uid]);
  assert.ok(JSON.parse(miluPets.pet_list).some(pet => pet.petId === 161), '463 gives 米鲁');
  assert.notEqual((await complete(milu, 463, 0)).result, 0, '463 is one-time');
  console.log('quest 463: accepted and completed with the normal commands, gives 米鲁 (161)');

  // 3. Training device on map 100 (TALK_CATE 26): 3000 积累经验 once per Beijing day, 103303 on a repeat.
  for (const sql of new (load('DataBase/migrations/scripts/021_create_receiver_claims').Migration021CreateReceiverClaims)().upSQLite()) await db.Execute(sql);
  const { TalkCateHandler } = load('GameServer/Server/Packet/Recv/NoNo/ExperienceReceiverHandlers');
  const type26 = Buffer.alloc(4); type26.writeUInt32BE(26);
  const trainee = await fixture(25, { mapID: 100 });
  let bag = [];
  trainee.PetManager = { PetData: { GetPetsInBag: () => bag } };
  const cate = async () => { await new TalkCateHandler().Handle(trainee.Session, {}, type26); return trainee.packets.at(-1); };
  assert.equal((await cate()).result, 5000, 'refused without 杰拉德 in the bag');
  bag = [{ petId: 398 }];
  const first = await cate();
  assert.equal(first.result, 0);
  assert.equal((await state(trainee, 25)).wallet.allocatable_exp, 123 + 3000);
  assert.equal((await cate()).result, 103303, 'second use on the same day');
  assert.equal((await state(trainee, 25)).wallet.allocatable_exp, 123 + 3000);
  const realNow = Date.now; Date.now = () => realNow() + 86400 * 1000;
  try { assert.equal((await cate()).result, 0, 'next day'); } finally { Date.now = realNow; }
  assert.equal((await state(trainee, 25)).wallet.allocatable_exp, 123 + 6000);
  trainee.Data.mapID = 1;
  assert.equal((await cate()).result, 5000, 'refused outside map 100');
  console.log('training device: 3000 积累经验 once a day, 103303 on repeat');

  // 4. Capsules: 300008 has Bonus 2 like 300003, 300009 has Bonus 256 like 300006.
  const { BattleTurnService } = load('GameServer/Game/Battle/services/BattleTurnService');
  const turn = Object.create(BattleTurnService.prototype);
  assert.equal(turn.GetPokeBallType(300008), turn.GetPokeBallType(300003));
  assert.equal(turn.GetPokeBallType(300009), turn.GetPokeBallType(300006));
  console.log('capsules: 300008 = 300003, 300009 = 300006');

  // 5. 厄斯 on map 329 (kose's own encounter data).
  const { GetStoryEncounter } = load('GameServer/Game/Battle/StoryEncounters');
  const visitor = { Data: { mapID: 329, actionType: 0, superNono: 0, clothIds: [] }, BattleManager: { GetCurrentBattle: () => null } };
  const encounter = GetStoryEncounter(visitor, 329, 0);
  assert.equal(encounter?.petId, 287); assert.equal(encounter.level, 29);
  console.log('map 329: 厄斯 (287) Lv29 encounter found');
  for (const [mapID, region, petId, level, capture] of [[315,0,128,16,true],[404,0,454,20,true],[111,0,143,15,true],[342,0,414,31,true],
      [9,0,125,100,false],[102,0,124,100,false],[107,0,432,100,false],[107,1,432,100,false],[107,2,432,100,false]]) {
    const row = GetStoryEncounter({ ...visitor, Data: { ...visitor.Data, mapID } }, mapID, region);
    assert.deepEqual([row?.petId, row?.level, row?.capture], [petId, level, capture], `encounter ${mapID}/${region}`);
  }
  console.log('kept encounters: 波古, 霹雳兽, 卡塔, 乌鲁, 萨格罗斯, 英卡洛斯, 杰西卡×3');

  // 6. 奇塔 on map 305: one capture per account; 200013 reports it.
  const { BattleManager } = load('GameServer/Game/Battle/BattleManager');
  const qitaPlayer = await fixture(25, { mapID: 305 });
  const { TalkCountHandler } = load('GameServer/Server/Packet/Recv/NoNo/ExperienceReceiverHandlers');
  const type200013 = Buffer.alloc(4); type200013.writeUInt32BE(200013);
  const talkCount = async () => { await new TalkCountHandler().Handle(qitaPlayer.Session, {}, type200013); return qitaPlayer.packets.at(-1).body.readUInt32BE(0); };
  assert.equal(await talkCount(), 0);
  const created = [];
  const manager = Object.create(BattleManager.prototype);
  Object.assign(manager, { Player: qitaPlayer, _battleEpoch: 1, _currentBattle: null,
    _initService: { CreatePVEBattle: async (pet, level) => { created.push([pet, level]); return null; } } });
  await manager.ChallengeBoss(305, 0);
  assert.deepEqual(created, [[102, 19]], '305 starts 奇塔 Lv19');
  await db.Execute("INSERT INTO receiver_claims (owner_id, reward_key, period_start, claimed_at, amount) VALUES (?, 'closed-space:305:qita', 0, 1, 1)", [qitaPlayer.Uid]);
  assert.equal(await talkCount(), 1);
  await manager.ChallengeBoss(305, 0);
  assert.equal(created.length, 1, 'no second 奇塔 fight after a capture');
  console.log('map 305: 奇塔 Lv19, count 200013 turns to 1 after the capture');

  // 7. Map 60 (塔克星 second entrance) uses the 哈莫雷特 configuration of map 57.
  const bosses = [];
  const hamo = Object.create(BattleManager.prototype);
  Object.assign(hamo, { Player: Object.assign(Object.create(qitaPlayer), { Data: { ...qitaPlayer.Data, mapID: 60 },
      ChallengeProgressManager: { HasDefeatedSPTBoss: () => true }, PetManager: { GetPetsInBag: () => [{ hp: 1 }] } }),
    _battleEpoch: 1, _currentBattle: null, _initService: { CreateBossBattle: async (mapId, param2) => { bosses.push([mapId, param2]); return null; } } });
  await hamo.ChallengeBoss(60, 0);
  assert.deepEqual(bosses, [[57, 0]]);
  console.log('map 60: 哈莫雷特 uses the map 57 boss configuration');
  console.log('fillable content checks passed');
})().catch(error => { console.error(error); process.exitCode = 1; }).finally(async () => {
  for (const p of players) {
    for (const data of [p.Data, p.ItemManager?.ItemData, p.TaskManager?.TaskData, DataCache.Instance.Get('player', p.Uid)]) clearTimeout(data?._saveTimer);
    helper.RemoveCache(p.Uid);
  }
  await db.Shutdown(); fs.rmSync(tmp, { recursive: true, force: true });
});
