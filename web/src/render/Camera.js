/**
 * PerspectiveCamera — orbit camera around a target point in metres.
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

export class PerspectiveCamera {
  constructor({
    target = [0, 0, 0],
    yaw = 0.6,
    pitch = 0.45,
    distance = 10,
    fovY = Math.PI / 4,
    near = 0.05,
    far = 200
  } = {}) {
    this.target = [...target];
    this.yaw = yaw;
    this.pitch = pitch;
    this.distance = distance;
    this.fovY = fovY;
    this.near = near;
    this.far = far;
  }

  /** Camera position in metres. */
  get eye() {
    const cp = Math.cos(this.pitch);
    const sp = Math.sin(this.pitch);
    return [
      this.target[0] + this.distance * cp * Math.sin(this.yaw),
      this.target[1] + this.distance * sp,
      this.target[2] + this.distance * cp * Math.cos(this.yaw)
    ];
  }

  orbit(deltaYaw, deltaPitch) {
    this.yaw += deltaYaw;
    this.pitch = clamp(this.pitch + deltaPitch, 0.08, 1.45);
  }

  /** Move the eye nearer or farther, kept between the near and far limits. */
  dolly(factor) {
    this.distance = clamp(this.distance * factor, this.near * 40, this.far * 0.3);
  }

  /** Column-major view-projection matrix for the given aspect ratio. */
  viewProjection(aspect) {
    const projection = perspective(this.fovY, aspect, this.near, this.far);
    const view = lookAt(this.eye, this.target);
    return multiply(projection, view);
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
