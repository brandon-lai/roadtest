/**
 * A person at a keyboard. Keys become pedals, a steering target and a signal;
 * held arrow keys look over a shoulder or back, which the examiner counts as
 * mirror checks. Optional delay holds every input back by N seconds of sim
 * time, so a visitor can feel what a slow model feels.
 */
export interface KeyState {
  up: boolean;
  down: boolean;
  left: boolean;
  right: boolean;
  /** Held: look left, right or back. */
  lookLeft: boolean;
  lookRight: boolean;
  lookBack: boolean;
}

export interface ControlArgs {
  throttle: number;
  brake: number;
  reverse: boolean;
  steer: number;
  signal: 'left' | 'right' | 'off';
}

export class KeyboardDriver {
  steer = 0;
  reverse = false;
  signal: 'left' | 'right' | 'off' = 'off';

  /** Signal keys toggle; pressing the same side again cancels. */
  toggleSignal(side: 'left' | 'right'): void {
    this.signal = this.signal === side ? 'off' : side;
  }

  /**
   * One frame of input. `speed` is the car's signed speed in m/s: holding
   * down while stopped selects reverse; holding up while stopped selects drive.
   */
  control(keys: KeyState, speed: number, dt: number): ControlArgs {
    const rate = 160 * dt;
    const centre = 220 * dt;
    if (keys.left && !keys.right) this.steer = Math.max(-100, this.steer - rate);
    else if (keys.right && !keys.left) this.steer = Math.min(100, this.steer + rate);
    else this.steer = Math.abs(this.steer) <= centre ? 0 : this.steer - Math.sign(this.steer) * centre;
    const stopped = Math.abs(speed) < 0.15;
    if (stopped && keys.down && !keys.up) this.reverse = true;
    if (stopped && keys.up && !keys.down) this.reverse = false;
    let throttle = 0;
    let brake = 0;
    if (this.reverse) {
      if (keys.down) throttle = 0.6;
      if (keys.up) brake = 1;
    } else {
      if (keys.up) throttle = 1;
      if (keys.down) brake = 1;
    }
    return { throttle, brake, reverse: this.reverse, steer: Math.round(this.steer), signal: this.signal };
  }

  view(keys: KeyState): 'front' | 'left' | 'right' | 'rear' {
    if (keys.lookLeft) return 'left';
    if (keys.lookRight) return 'right';
    if (keys.lookBack) return 'rear';
    return 'front';
  }
}

export function sameControl(a: ControlArgs | null, b: ControlArgs): boolean {
  return !!a && a.throttle === b.throttle && a.brake === b.brake && a.reverse === b.reverse && a.steer === b.steer && a.signal === b.signal;
}
