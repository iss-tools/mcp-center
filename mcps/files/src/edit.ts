/**
 * Text replacement for `fs_edit`.
 *
 * `String.prototype.replace(pattern, replacement)` treats `$&`, `$1`, `$$`
 * inside the replacement as patterns even when `pattern` is a plain string.
 * Editing code that contains `$&` therefore used to silently rewrite the file.
 */
export function applyEdit(
  content: string,
  oldText: string,
  newText: string,
  replaceAll: boolean
): { updated: string; count: number } {
  const count = content.split(oldText).length - 1
  if (count === 0) return { updated: content, count: 0 }
  if (count > 1 && !replaceAll) return { updated: content, count }

  if (replaceAll) {
    return { updated: content.split(oldText).join(newText), count }
  }
  // 函数式替换：返回值不做 $ 展开。
  return { updated: content.replace(oldText, () => newText), count }
}
