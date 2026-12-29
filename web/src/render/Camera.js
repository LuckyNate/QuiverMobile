/**
 * PerspectiveCamera — third-person orbit camera that follows a target point.
 *
 * The eye sits on a sphere around the follow target and looks at it. Orbit
 * input turns the sphere; dolly input changes its radius. update() moves the
 * eye with the target, pulls the eye in when terrain blocks the view, and
 * smooths the motion.
 */

const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
const subtract = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0]
];
const normalize = (v) => {
  const length = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / length, v[1] / length, v[2] / length];
};

const MIN_CAMERA_DISTANCE = 0.2;
const COLLISION_STEP_METRES = 0.1;

export class PerspectiveCamera {
  constructor({
    target = [0, 0, 0],
    yaw = 0.55,
    pitch = 0.42,
    distance = 5.2,
    minDistance = 2.4,
    maxDistance = 9,
    fovY = Math.PI / 3,
    near = 0.05,
    far = 5000
  } = {}) {
    this.target = [...target];
    this.yaw = yaw;
    this.pitch = pitch;
    this.distance = distance;
    this.minDistance = minDistance;
    this.maxDistance = maxDistance;
    this.fovY = fovY;
    this.near = near;
    this.far = far;
    this.position = [...target];
    this.clearDistance = distance;
    this.ready = false;
  }

  /** Smoothed camera position in metres. */
  get eye() { return this.position; }

  /** Eye position at the current orbit angles and requested distance. */
  get desiredEye() { return this.#orbitEye(this.distance); }

  orbit(deltaYaw, deltaPitch) {
    this.yaw += deltaYaw;
    this.pitch = clamp(this.pitch + deltaPitch, 0.12, 1.05);
  }

  /** Move the eye nearer or farther, kept between the distance limits. */
  dolly(factor) {
    this.distance = clamp(this.distance * factor, this.minDistance, this.maxDistance);
  }

  /**
   * Follow a target in metres. blocked(x, y, z) returns true when a terrain
   * Boxel fills that point; the eye stops just in front of the first hit.
   */
  update(target, deltaSeconds, blocked = null) {
    this.target = [...target];
    const direction = normalize(subtract(this.#orbitEye(this.distance), this.target));
    let safeDistance = this.distance;
    if (blocked) {
      for (let step = MIN_CAMERA_DISTANCE; step < this.distance; step += COLLISION_STEP_METRES) {
        const x = this.target[0] + direction[0] * step;
        const y = this.target[1] + direction[1] * step;
        const z = this.target[2] + direction[2] * step;
        if (blocked(x, y, z)) {
          safeDistance = Math.max(MIN_CAMERA_DISTANCE, step - COLLISION_STEP_METRES);
          break;
        }
      }
    }

    const desired = this.#orbitEye(safeDistance);
    // Moving closer snaps so a wall never clips through the view; moving
    // farther or following the target eases out smoothly.
    const snap = !this.ready || safeDistance < this.clearDistance - 1e-4;
    const dt = Math.max(0, deltaSeconds);
    const alpha = snap ? 1 : 1 - Math.exp(-dt * 16);
    this.position = [
      this.position[0] + (desired[0] - this.position[0]) * alpha,
      this.position[1] + (desired[1] - this.position[1]) * alpha,
      this.position[2] + (desired[2] - this.position[2]) * alpha
    ];
    this.clearDistance = safeDistance;
    this.ready = true;
  }

  /** Column-major view-projection matrix for the given aspect ratio. */
  viewProjection(aspect) {
    const projection = perspective(this.fovY, aspect, this.near, this.far);
    const view = lookAt(this.position, this.target);
    return multiply(projection, view);
  }

  #orbitEye(distance) {
    const cp = Math.cos(this.pitch);
    const sp = Math.sin(this.pitch);
    return [
      this.target[0] + distance * cp * Math.sin(this.yaw),
      this.target[1] + distance * sp,
      this.target[2] + distance * cp * Math.cos(this.yaw)
    ];
  }
}

function perspective(fovY, aspect, near, far) {
  const f = 1 / Math.tan(fovY / 2);
  const nf = 1 / (near - far);
  return new Float32Array([
    f / aspect, 0, 0, 0,
    0, f, 0, 0,
    0, 0, (far + near) * nf, -1,
    0, 0, 2 * far * near * nf, 0
  ]);
}

function lookAt(eye, target) {
  const z = normalize(subtract(eye, target));
  const x = normalize(cross([0, 1, 0], z));
  const y = cross(z, x);
  return new Float32Array([
    x[0], y[0], z[0], 0,
    x[1], y[1], z[1], 0,
    x[2], y[2], z[2], 0,
    -dot(x, eye), -dot(y, eye), -dot(z, eye), 1
  ]);
}

function multiply(a, b) {
  const out = new Float32Array(16);
  for (let column = 0; column < 4; column++) {
    for (let row = 0; row < 4; row++) {
      let sum = 0;
      for (let k = 0; k < 4; k++) sum += a[k * 4 + row] * b[column * 4 + k];
      out[column * 4 + row] = sum;
    }
  }
  return out;
}
