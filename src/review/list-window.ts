/**
 * 长列表每批条数（2026-12-02）
 *
 * 只控制“一次画多少”，不限制数据总量；滚到底由 AutoList 继续追加。
 * 数字取小一点：卡片带着按钮和图标，一批 60 张在移动端也不会顿。
 */
export const QUEUE_BATCH = 60;
export const MANAGER_BATCH = 60;
export const BOOK_GROUP_BATCH = 40;
export const PICK_BATCH = 80;
export const FOLDER_ADD_BATCH = 100;
export const WIZARD_BATCH = 20;
export const ANKI_DECK_BATCH = 80;
export const SESSION_QUEUE_BATCH = 80;
