const DAY = 86400000;
const near = (ms) => Math.abs(ms - Date.now()) < 20 * 365 * DAY;

// What value() returned, as a number that can be compared. A date counts as the days that are left:
// as a plain number, one month more would hardly change it
export function size(v) {
  if (v === null || v === undefined || v === "") return 0;
  const n = Number(v);
  let ms;
  if (v instanceof Date) ms = +v;
  else if (Number.isNaN(n)) ms = Date.parse(v);
  else if (near(n)) ms = n;
  else if (near(n * 1000)) ms = n * 1000;
  else return n;
  if (Number.isNaN(ms)) throw Error("bad-value");
  return Math.max(0, (ms - Date.now()) / DAY);
}
