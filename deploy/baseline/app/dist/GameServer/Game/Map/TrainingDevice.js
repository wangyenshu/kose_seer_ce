"use strict";
// 地图 100 英佩恩堡垒的训练装置（TALK_CATE 领取类型 26）。数值全部取自客户端 MapProcess_100：
// - 跟随精灵须为 397、398 或 432 才会发出请求（"必须把杰拉德带在身边才能启动装置！"）；
// - 成功后提示"3000积累经验已经存入你的经验分配器中"；
// - 结果码 103303 时提示"今天的训练课程已经完毕，请明天再来！"，即每天一次。
// 服务端看不到跟随状态，只核对背包里有这三种精灵之一。日界按北京时间零点，与本服其他每日奖励一致。
Object.defineProperty(exports, "__esModule", { value: true });
exports.TrainingDeviceAlreadyClaimed = exports.TYPE = exports.ERROR_ALREADY_CLAIMED = void 0;
exports.Count = Count;
exports.Claim = Claim;
const CommitBalanceReward_1 = require("../Reward/CommitBalanceReward");
const DatabaseManager_1 = require("../../../DataBase/DatabaseManager");
const TYPE = 26, MAP_ID = 100, EXPERIENCE = 3000, KEY = 'training-device:26';
const PETS = new Set([397, 398, 432]);
exports.TYPE = TYPE;
exports.ERROR_ALREADY_CLAIMED = 103303;
class TrainingDeviceAlreadyClaimed extends Error {
}
exports.TrainingDeviceAlreadyClaimed = TrainingDeviceAlreadyClaimed;
function dayStart(seconds) {
    return Math.floor((seconds + 28800) / 86400) * 86400 - 28800;
}
function validate(player) {
    if (player.Data.mapID !== MAP_ID)
        throw new Error('Training device requires map 100');
    if (!player.PetManager.PetData.GetPetsInBag().some(pet => PETS.has(pet.petId)))
        throw new Error('Training device requires pet 397, 398 or 432');
}
async function Count(player) {
    if (player.Data.mapID !== MAP_ID)
        throw new Error('Training device requires map 100');
    return DatabaseManager_1.DatabaseManager.Instance.WithConnection(async (driver) => {
        const rows = await driver.query('SELECT amount FROM receiver_claims WHERE owner_id = ? AND reward_key = ? AND period_start = ?', [player.Uid, KEY, dayStart(Math.floor(Date.now() / 1000))]);
        return rows.length ? 1 : 0;
    });
}
async function Claim(player) {
    validate(player);
    await (0, CommitBalanceReward_1.CommitBalanceReward)(player, { experience: EXPERIENCE }, async (driver, now) => {
        validate(player);
        const day = dayStart(now);
        const claimed = await driver.query('SELECT amount FROM receiver_claims WHERE owner_id = ? AND reward_key = ? AND period_start = ?', [player.Uid, KEY, day]);
        if (claimed.length)
            throw new TrainingDeviceAlreadyClaimed('Training device already used today');
        const write = await driver.execute('INSERT INTO receiver_claims (owner_id, reward_key, period_start, claimed_at, amount) VALUES (?, ?, ?, ?, ?)', [player.Uid, KEY, day, now, EXPERIENCE]);
        if (write.affectedRows !== 1)
            throw new Error('Training device claim was not saved');
        return () => { };
    });
    // MapProcess_100 does not read the reply body; id 0 follows ExperienceReceiver's placeholder.
    return [{ itemId: 0, count: EXPERIENCE }];
}
