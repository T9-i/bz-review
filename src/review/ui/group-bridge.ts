/* 点一下复制群号（与 reader 关于条同口径） */
import { notice } from '../../core/notice';
import { currentQqGroupNumber } from './bzr-data';

export async function copyReviewGroupId(): Promise<void> {
  const id = currentQqGroupNumber();
  try {
    await navigator.clipboard.writeText(id);
    notice(`已复制群号 ${id}，去 QQ 搜索就能找到`, 'success');
  } catch {
    notice(`复制失败，群号是 ${id}`, 'error');
  }
}
