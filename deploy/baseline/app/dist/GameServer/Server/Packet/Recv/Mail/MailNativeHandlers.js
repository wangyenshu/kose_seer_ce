"use strict";
// 邮件读取、标记已读、删除（2753–2756），按原版客户端 MailManager / MailCmdListener 的协议实现（2026-12）。
// 原先的 MailGetContent/SetReaded/Delete/DelAll 处理器只读一个邮件号，回包也多出成功标志，与客户端不符，未加载。
const { Opcode, InjectType } = require("../../../../../shared/decorators/Opcode");
const { CommandID } = require("../../../../../shared/protocol/CommandID");
const { PacketEmpty } = require("../../Send/PacketEmpty");
const { DatabaseHelper } = require("../../../../../DataBase/DatabaseHelper");
const { Logger } = require("../../../../../shared/utils/Logger");

function raw(command, body) {
    return { getCmdId: () => command, getResult: () => 0, serialize: () => body };
}
/** 请求体：数量(4) + 邮件号(4)×数量。 */
function readIds(body) {
    if (body.length < 4) return null;
    const count = body.readUInt32BE(0);
    if (count > 1000 || body.length !== 4 + count * 4) return null;
    return Array.from({ length: count }, (_, index) => body.readUInt32BE(4 + index * 4));
}
/** 回包：id、模板、时间、发件人号、发件人昵称(16)、已读(4)、正文长度(4)、正文。 */
function contentBody(mail) {
    const content = Buffer.from(String(mail.content ?? ''), 'utf8');
    const body = Buffer.alloc(32 + 8 + content.length);
    body.writeUInt32BE(mail.id >>> 0, 0);
    body.writeUInt32BE((mail.mailType ?? 0) >>> 0, 4);
    body.writeUInt32BE((mail.sendTime ?? 0) >>> 0, 8);
    body.writeUInt32BE((mail.senderId ?? 0) >>> 0, 12);
    const nick = Buffer.from(String(mail.senderNick ?? ''), 'utf8');
    nick.copy(body, 16, 0, Math.min(nick.length, 16));
    body.writeUInt32BE(1, 32);
    body.writeUInt32BE(content.length, 36);
    content.copy(body, 40);
    return body;
}
class MailGetContentNativeHandler {
    async Handle(session, _head, body) {
        const player = session.Player;
        if (!player) return;
        const mail = body.length === 4 ? player.MailManager.MailData.GetMail(body.readUInt32BE(0)) : null;
        if (!mail) {
            await player.SendPacket(new PacketEmpty(CommandID.MAIL_GET_CONTENT).setResult(5001));
            return;
        }
        if (!mail.isRead) {
            player.MailManager.MailData.MarkAsRead(mail.id);
            await DatabaseHelper.Instance.SaveMailData(player.MailManager.MailData);
        }
        await player.SendPacket(raw(CommandID.MAIL_GET_CONTENT, contentBody(mail)));
    }
}
class MailSetReadedNativeHandler {
    async Handle(session, _head, body) {
        const player = session.Player;
        if (!player) return;
        const ids = readIds(body);
        if (!ids) {
            await player.SendPacket(new PacketEmpty(CommandID.MAIL_SET_READED).setResult(5001));
            return;
        }
        const data = player.MailManager.MailData;
        let changed = false;
        for (const id of ids) changed = data.MarkAsRead(id) || changed;
        if (changed) await DatabaseHelper.Instance.SaveMailData(data);
        await player.SendPacket(new PacketEmpty(CommandID.MAIL_SET_READED));
    }
}
class MailDeleteNativeHandler {
    async Handle(session, _head, body) {
        const player = session.Player;
        if (!player) return;
        const ids = readIds(body);
        if (!ids) {
            await player.SendPacket(new PacketEmpty(CommandID.MAIL_DELETE).setResult(5001));
            return;
        }
        const data = player.MailManager.MailData;
        // 带未领取附件的邮件不删除；客户端收到回包后按请求列表在本地删除，重新打开邮箱时以服务端为准。
        let changed = false;
        for (const id of ids) {
            const mail = data.GetMail(id);
            if (mail && !(mail.hasAttachment && !mail.isClaimed)) changed = data.DeleteMail(id) || changed;
        }
        if (changed) await DatabaseHelper.Instance.SaveMailData(data);
        await player.SendPacket(new PacketEmpty(CommandID.MAIL_DELETE));
    }
}
class MailDelAllNativeHandler {
    async Handle(session, _head, _body) {
        const player = session.Player;
        if (!player) return;
        const data = player.MailManager.MailData;
        const before = data.MailList.length;
        data.MailList = data.MailList.filter(mail => mail.hasAttachment && !mail.isClaimed);
        if (data.MailList.length !== before) await DatabaseHelper.Instance.SaveMailData(data);
        Logger.Info(`[Mail] 清空邮件: uid=${player.Uid}, removed=${before - data.MailList.length}`);
        await player.SendPacket(new PacketEmpty(CommandID.MAIL_DEL_ALL));
    }
}
Opcode(CommandID.MAIL_GET_CONTENT, InjectType.NONE)(MailGetContentNativeHandler);
Opcode(CommandID.MAIL_SET_READED, InjectType.NONE)(MailSetReadedNativeHandler);
Opcode(CommandID.MAIL_DELETE, InjectType.NONE)(MailDeleteNativeHandler);
Opcode(CommandID.MAIL_DEL_ALL, InjectType.NONE)(MailDelAllNativeHandler);
module.exports = { MailGetContentNativeHandler, MailSetReadedNativeHandler, MailDeleteNativeHandler, MailDelAllNativeHandler };
