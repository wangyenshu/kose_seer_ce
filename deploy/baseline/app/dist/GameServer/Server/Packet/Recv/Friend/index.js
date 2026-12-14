"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __exportStar = (this && this.__exportStar) || function(m, exports) {
    for (var p in m) if (p !== "default" && !Object.prototype.hasOwnProperty.call(exports, p)) __createBinding(exports, m, p);
};
Object.defineProperty(exports, "__esModule", { value: true });
__exportStar(require("./GetRelationListHandler"), exports);
__exportStar(require("./SeeOnlineHandler"), exports);
// 2158/2159 在客户端是 REQUEST_OUT/REQUEST_ANSWER（邀请前往），不是好友/黑名单列表，FriendListHandler 与 BlackListHandler 不加载。
__exportStar(require("./FriendAddHandler"), exports);
__exportStar(require("./FriendAnswerHandler"), exports);
__exportStar(require("./FriendRemoveHandler"), exports);
__exportStar(require("./BlackAddHandler"), exports);
__exportStar(require("./BlackRemoveHandler"), exports);
//# sourceMappingURL=index.js.map