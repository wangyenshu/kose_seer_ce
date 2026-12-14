"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.FriendManager = void 0;
const BaseManager_1 = require("../Base/BaseManager");
const utils_1 = require("../../../shared/utils");
const DatabaseHelper_1 = require("../../../DataBase/DatabaseHelper");
const DataSaver_1 = require("../../../DataBase/savers/DataSaver");
const OnlineTracker_1 = require("../Player/OnlineTracker");
const PlayerRepository_1 = require("../../../DataBase/repositories/Player/PlayerRepository");
const Send_1 = require("../../Server/Packet/Send");
const PacketEmpty_1 = require("../../Server/Packet/Send/PacketEmpty");
const CommandID_1 = require("../../../shared/protocol/CommandID");
const BaseProto_1 = require("../../../shared/proto/base/BaseProto");
/** INFORM(8001)：类型、米米号、昵称(16)、是否同意、服务器号、地图类型、地图号、地图名(64)，共 104 字节。 */
class PacketInform extends BaseProto_1.BaseProto {
    constructor(type, userId, nick, accept, mapId) {
        super(CommandID_1.CommandID.INFORM);
        this.type = type;
        this.userId = userId;
        this.nick = nick ?? '';
        this.accept = accept ? 1 : 0;
        this.mapId = mapId ?? 0;
    }
    serialize() {
        const body = Buffer.alloc(104);
        body.writeUInt32BE(this.type >>> 0, 0);
        body.writeUInt32BE(this.userId >>> 0, 4);
        const nick = Buffer.from(String(this.nick), 'utf8');
        nick.copy(body, 8, 0, Math.min(nick.length, 16));
        body.writeUInt32BE(this.accept, 24);
        body.writeUInt32BE(1, 28);
        body.writeUInt32BE(0, 32);
        body.writeUInt32BE(this.mapId >>> 0, 36);
        return body;
    }
}
/**
 * 好友管理器
 * 负责处理好友相关的业务逻辑
 *
 * 架构特点：
 * - 继承 BaseManager，获得便捷方法
 * - 持有 FriendData 对象（直接映射数据库）
 * - 直接操作 FriendData 的属性（Array.push、Array.splice 等）
 * - FriendData 继承 BaseData，自动保存（100ms 防抖）
 * - 不需要手动调用 save()
 */
class FriendManager extends BaseManager_1.BaseManager {
    /** 好友数据 */
    FriendData;
    /** 玩家数据仓库（用于查询其他玩家信息）*/
    _playerRepo;
    constructor(player) {
        super(player);
        this._playerRepo = new PlayerRepository_1.PlayerRepository();
    }
    /**
     * 初始化（加载好友数据）
     */
    async Initialize() {
        this.FriendData = await DatabaseHelper_1.DatabaseHelper.Instance.GetInstanceOrCreateNew_FriendData(this.UserID);
        utils_1.Logger.Debug(`[FriendManager] 好友数据已加载: uid=${this.UserID}, friends=${this.FriendData.FriendList.length}`);
    }
    // 好友申请、答复与黑名单按原版客户端协议处理（2026-12）：
    // - 申请与答复通过 INFORM(8001) 推送给对方；对方不在线时，申请在其下次读取关系列表时补发。
    // - FRIEND_ADD / FRIEND_ANSWER 的回包客户端不读取；FRIEND_REMOVE、BLACK_REMOVE 收到任意回包即在本地删除；
    //   BLACK_ADD 回包须带对方米米号。
    // - FriendData 的四个列表是普通数组，push/splice 不会触发自动保存；每次修改后双方都在回包前显式保存，
    //   否则对方离线且数据已在缓存中时，修改只留在内存里，重启后丢失。
    async Persist(...datas) {
        for (const data of new Set(datas.filter(Boolean)))
            await DataSaver_1.DataSaver.Instance.Save('friend', data, true);
    }
    async PlayerExists(uid) {
        if (!Number.isInteger(uid) || uid <= 0 || uid === this.UserID)
            return false;
        return Boolean(OnlineTracker_1.OnlineTracker.Instance.GetPlayerSession(uid)?.Player || await this._playerRepo.FindByUserId(uid));
    }
    OnlinePlayer(uid) {
        const session = OnlineTracker_1.OnlineTracker.Instance.GetPlayerSession(uid);
        const player = session?.Player;
        return player && player.Session === session && !session.Socket?.destroyed ? player : null;
    }
    async Inform(targetUid, type, accept, from) {
        const target = this.OnlinePlayer(targetUid);
        if (!target)
            return;
        const sender = from ?? { uid: this.UserID, nick: this.Player.Data.nick, mapId: this.Player.Data.mapID };
        await target.SendPacket(new PacketInform(type, sender.uid, sender.nick, accept, sender.mapId));
    }
    static Remove(list, uid) {
        const index = list.indexOf(uid);
        if (index > -1)
            list.splice(index, 1);
    }
    async MakeFriends(other, otherUid) {
        FriendManager.Remove(this.FriendData.ReceiveApplyList, otherUid);
        FriendManager.Remove(this.FriendData.SendApplyList, otherUid);
        FriendManager.Remove(other.ReceiveApplyList, this.UserID);
        FriendManager.Remove(other.SendApplyList, this.UserID);
        if (!this.FriendData.FriendList.includes(otherUid))
            this.FriendData.FriendList.push(otherUid);
        if (!other.FriendList.includes(this.UserID))
            other.FriendList.push(this.UserID);
    }
    /**
     * 添加好友（发送好友申请）
     */
    async HandleAddFriend(targetUid) {
        try {
            if (!await this.PlayerExists(targetUid)) {
                await this.Player.SendPacket(new PacketEmpty_1.PacketEmpty(CommandID_1.CommandID.FRIEND_ADD).setResult(5001));
                return;
            }
            const target = await DatabaseHelper_1.DatabaseHelper.Instance.GetInstanceOrCreateNew_FriendData(targetUid);
            if (this.FriendData.FriendList.includes(targetUid) || this.FriendData.BlackList.includes(targetUid) ||
                target.BlackList.includes(this.UserID)) {
                // 已是好友、在自己黑名单或被对方拉黑：不转达申请
            }
            else if (this.FriendData.ReceiveApplyList.includes(targetUid)) {
                // 双方互相申请：直接成为好友，并通知双方
                await this.MakeFriends(target, targetUid);
                await this.Persist(this.FriendData, target);
                await this.Inform(targetUid, CommandID_1.CommandID.FRIEND_ANSWER, 1);
                const other = this.OnlinePlayer(targetUid);
                const row = other ? null : await this._playerRepo.FindByUserId(targetUid);
                await this.Player.SendPacket(new PacketInform(CommandID_1.CommandID.FRIEND_ANSWER, targetUid,
                    other ? other.Data.nick : row?.nick, 1, other ? other.Data.mapID : 0));
            }
            else {
                if (!this.FriendData.SendApplyList.includes(targetUid))
                    this.FriendData.SendApplyList.push(targetUid);
                if (!target.ReceiveApplyList.includes(this.UserID))
                    target.ReceiveApplyList.push(this.UserID);
                await this.Persist(this.FriendData, target);
                await this.Inform(targetUid, CommandID_1.CommandID.FRIEND_ADD, 0);
                utils_1.Logger.Info(`[FriendManager] 发送好友申请: ${this.UserID} -> ${targetUid}`);
            }
            await this.Player.SendPacket(new Send_1.PacketFriendAdd(targetUid));
        }
        catch (error) {
            utils_1.Logger.Error(`[FriendManager] HandleAddFriend failed`, error);
            await this.Player.SendPacket(new PacketEmpty_1.PacketEmpty(CommandID_1.CommandID.FRIEND_ADD).setResult(5000));
        }
    }
    /**
     * 确认添加好友（接受好友申请）
     */
    async HandleConfirmAddFriend(targetUid) {
        try {
            if (!this.FriendData.ReceiveApplyList.includes(targetUid) || !await this.PlayerExists(targetUid)) {
                await this.Player.SendPacket(new PacketEmpty_1.PacketEmpty(CommandID_1.CommandID.FRIEND_ANSWER).setResult(5001));
                return;
            }
            const target = await DatabaseHelper_1.DatabaseHelper.Instance.GetInstanceOrCreateNew_FriendData(targetUid);
            FriendManager.Remove(this.FriendData.BlackList, targetUid);
            await this.MakeFriends(target, targetUid);
            await this.Persist(this.FriendData, target);
            await this.Inform(targetUid, CommandID_1.CommandID.FRIEND_ANSWER, 1);
            utils_1.Logger.Info(`[FriendManager] 接受好友申请: ${this.UserID} <- ${targetUid}`);
            await this.Player.SendPacket(new Send_1.PacketFriendAnswer(1));
        }
        catch (error) {
            utils_1.Logger.Error(`[FriendManager] HandleConfirmAddFriend failed`, error);
            await this.Player.SendPacket(new PacketEmpty_1.PacketEmpty(CommandID_1.CommandID.FRIEND_ANSWER).setResult(5000));
        }
    }
    /**
     * 拒绝好友申请
     */
    async HandleRefuseAddFriend(targetUid) {
        try {
            if (this.FriendData.ReceiveApplyList.includes(targetUid)) {
                const target = await DatabaseHelper_1.DatabaseHelper.Instance.GetInstanceOrCreateNew_FriendData(targetUid);
                FriendManager.Remove(this.FriendData.ReceiveApplyList, targetUid);
                FriendManager.Remove(target.SendApplyList, this.UserID);
                await this.Persist(this.FriendData, target);
                await this.Inform(targetUid, CommandID_1.CommandID.FRIEND_ANSWER, 0);
                utils_1.Logger.Info(`[FriendManager] 拒绝好友申请: ${this.UserID} <- ${targetUid}`);
            }
            await this.Player.SendPacket(new Send_1.PacketFriendAnswer(0));
        }
        catch (error) {
            utils_1.Logger.Error(`[FriendManager] HandleRefuseAddFriend failed`, error);
        }
    }
    /**
     * 删除好友（双向）
     */
    async HandleRemoveFriend(targetUid) {
        try {
            await this.RemoveFriendship(targetUid);
        }
        catch (error) {
            utils_1.Logger.Error(`[FriendManager] HandleRemoveFriend failed`, error);
        }
        // 客户端收到回包即在本地删除
        await this.Player.SendPacket(new Send_1.PacketFriendRemove(0));
    }
    async RemoveFriendship(targetUid) {
        FriendManager.Remove(this.FriendData.FriendList, targetUid);
        let target = null;
        if (await this.PlayerExists(targetUid)) {
            target = await DatabaseHelper_1.DatabaseHelper.Instance.GetInstanceOrCreateNew_FriendData(targetUid);
            FriendManager.Remove(target.FriendList, this.UserID);
        }
        await this.Persist(this.FriendData, target);
        utils_1.Logger.Info(`[FriendManager] 删除好友: ${this.UserID} -> ${targetUid}`);
    }
    /**
     * 添加到黑名单（同时解除好友关系和未处理的申请）
     */
    async HandleAddToBlacklist(targetUid) {
        try {
            if (!await this.PlayerExists(targetUid)) {
                await this.Player.SendPacket(new PacketEmpty_1.PacketEmpty(CommandID_1.CommandID.BLACK_ADD).setResult(5001));
                return;
            }
            const target = await DatabaseHelper_1.DatabaseHelper.Instance.GetInstanceOrCreateNew_FriendData(targetUid);
            if (this.FriendData.FriendList.includes(targetUid))
                await this.RemoveFriendship(targetUid);
            FriendManager.Remove(this.FriendData.ReceiveApplyList, targetUid);
            FriendManager.Remove(this.FriendData.SendApplyList, targetUid);
            FriendManager.Remove(target.ReceiveApplyList, this.UserID);
            FriendManager.Remove(target.SendApplyList, this.UserID);
            if (!this.FriendData.BlackList.includes(targetUid))
                this.FriendData.BlackList.push(targetUid);
            await this.Persist(this.FriendData, target);
            utils_1.Logger.Info(`[FriendManager] 添加到黑名单: ${this.UserID} -> ${targetUid}`);
            const body = Buffer.alloc(4);
            body.writeUInt32BE(targetUid, 0);
            await this.Player.SendPacket({ getCmdId: () => CommandID_1.CommandID.BLACK_ADD, getResult: () => 0, serialize: () => body });
        }
        catch (error) {
            utils_1.Logger.Error(`[FriendManager] HandleAddToBlacklist failed`, error);
            await this.Player.SendPacket(new PacketEmpty_1.PacketEmpty(CommandID_1.CommandID.BLACK_ADD).setResult(5000));
        }
    }
    /**
     * 从黑名单移除
     */
    async HandleRemoveFromBlacklist(targetUid) {
        try {
            FriendManager.Remove(this.FriendData.BlackList, targetUid);
            await this.Persist(this.FriendData);
            utils_1.Logger.Info(`[FriendManager] 从黑名单移除: ${this.UserID} -> ${targetUid}`);
        }
        catch (error) {
            utils_1.Logger.Error(`[FriendManager] HandleRemoveFromBlacklist failed`, error);
        }
        // 客户端收到回包即在本地删除
        await this.Player.SendPacket(new Send_1.PacketBlackRemove(0));
    }
    /**
     * 补发离线期间收到的好友申请（客户端读取关系列表后调用）
     */
    async DeliverPendingApplies() {
        let pruned = false;
        for (const fromUid of [...this.FriendData.ReceiveApplyList]) {
            const online = this.OnlinePlayer(fromUid);
            const row = online ? null : await this._playerRepo.FindByUserId(fromUid);
            if (!online && !row) {
                FriendManager.Remove(this.FriendData.ReceiveApplyList, fromUid);
                pruned = true;
                continue;
            }
            await this.Player.SendPacket(new PacketInform(CommandID_1.CommandID.FRIEND_ADD, fromUid,
                online ? online.Data.nick : row.nick, 0, online ? online.Data.mapID : 0));
        }
        if (pruned)
            await this.Persist(this.FriendData);
    }
    /**
     * 获取好友列表
     */
    async HandleGetFriendList() {
        try {
            const friendInfos = [];
            for (const friendUid of this.FriendData.FriendList) {
                const friendData = await this._playerRepo.FindByUserId(friendUid);
                if (!friendData)
                    continue;
                const isOnline = OnlineTracker_1.OnlineTracker.Instance.IsOnline(friendUid);
                friendInfos.push({
                    userId: friendData.userID,
                    nickname: friendData.nick,
                    color: friendData.color,
                    isOnline: isOnline
                });
            }
            await this.Player.SendPacket(new Send_1.PacketFriendList(friendInfos));
        }
        catch (error) {
            utils_1.Logger.Error(`[FriendManager] HandleGetFriendList failed`, error);
        }
    }
    /**
     * 获取黑名单列表
     */
    async HandleGetBlacklist() {
        try {
            const blackInfos = [];
            for (const blackUid of this.FriendData.BlackList) {
                const blackData = await this._playerRepo.FindByUserId(blackUid);
                if (!blackData)
                    continue;
                blackInfos.push({
                    userId: blackData.userID,
                    nickname: blackData.nick,
                    color: blackData.color
                });
            }
            await this.Player.SendPacket(new Send_1.PacketBlackList(blackInfos));
        }
        catch (error) {
            utils_1.Logger.Error(`[FriendManager] HandleGetBlacklist failed`, error);
        }
    }
    /**
     * 查看在线好友
     */
    async HandleSeeOnline() {
        try {
            const onlineInfos = [];
            for (const friendUid of this.FriendData.FriendList) {
                if (OnlineTracker_1.OnlineTracker.Instance.IsOnline(friendUid)) {
                    const friendData = await this._playerRepo.FindByUserId(friendUid);
                    if (!friendData)
                        continue;
                    onlineInfos.push({
                        userId: friendData.userID,
                        serverId: 1,
                        mapType: 0,
                        mapId: friendData.mapID
                    });
                }
            }
            await this.Player.SendPacket(new Send_1.PacketSeeOnline(onlineInfos));
        }
        catch (error) {
            utils_1.Logger.Error(`[FriendManager] HandleSeeOnline failed`, error);
        }
    }
    // ==================== 公开 API（供跨玩家操作使用） ====================
    /**
     * 接收好友申请（由其他玩家的 FriendManager 调用）
     */
    ReceiveFriendApply(fromUid) {
        if (!this.FriendData.ReceiveApplyList.includes(fromUid)) {
            this.FriendData.ReceiveApplyList.push(fromUid);
        }
    }
    /**
     * 移除已发送的好友申请（对方确认/拒绝后调用）
     */
    RemoveSentApply(targetUid) {
        const idx = this.FriendData.SendApplyList.indexOf(targetUid);
        if (idx > -1) {
            this.FriendData.SendApplyList.splice(idx, 1);
        }
    }
    /**
     * 被添加为好友（对方确认申请后调用）
     */
    AddFriendEntry(friendUid) {
        if (!this.FriendData.FriendList.includes(friendUid)) {
            this.FriendData.FriendList.push(friendUid);
        }
    }
    /**
     * 被删除好友（对方删除好友后调用）
     */
    RemoveFriendEntry(friendUid) {
        const idx = this.FriendData.FriendList.indexOf(friendUid);
        if (idx > -1) {
            this.FriendData.FriendList.splice(idx, 1);
        }
    }
    /**
     * 获取好友列表（只读）
     */
    GetFriendList() {
        return this.FriendData.FriendList;
    }
    /**
     * 获取黑名单列表（只读）
     */
    GetBlackList() {
        return this.FriendData.BlackList;
    }
    // ==================== 业务方法 ====================
    /**
     * 登出清理
     */
    async OnLogout() {
        // FriendData 继承 BaseData，会自动保存
        // 这里不需要手动调用 save()
        utils_1.Logger.Debug(`[FriendManager] 玩家登出: uid=${this.UserID}`);
    }
}
exports.FriendManager = FriendManager;
exports.PacketInform = PacketInform;
//# sourceMappingURL=FriendManager.js.map