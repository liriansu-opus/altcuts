/** Shorter than a frame at 60 a second, longer than one at 90 or more. */
const REST = 12;

/**
 * Which frames may draw. A browser that is handed something new on every frame of a fast screen falls a frame
 * behind and never catches up, and then every press comes a frame or two late. So nothing that moves by itself
 * draws on two frames in a row there. A screen with 60 frames a second or fewer still gets all of them.
 */
export class Beat {
  private last = -Infinity;
  next(now: number) {
    if (now - this.last < REST) return false;
    this.last = now;
    return true;
  }
}

/** One step of a glide from `at` to `to`. Within `near` it has arrived, also when `to` keeps moving away. */
export const glide = (at: number, to: number, near = 0.05) => { const next = at + (to - at) * 0.38; return Math.abs(to - next) <= near ? to : next; };
