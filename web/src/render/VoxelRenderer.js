/**
 * VoxelRenderer — draws Mixels as instanced boxes in WebGL2.
 *
 * Each render box gives the minimum corner (x, y, z), the 3D extents
 * (width, height, length) in metres, the sRGB colour 0xRRGGBB and the
 * brightness (200..255) of its Boxel. Brightness scales the colour of the
 * 3D pixel.
 */

const VERTEX_SHADER = `#version 300 es
layout(location = 0) in vec3 aPosition;
layout(location = 1) in vec3 aNormal;
layout(location = 2) in vec3 aOffset;
layout(location = 3) in vec3 aSize;
layout(location = 4) in vec3 aColor;

uniform mat4 uViewProjection;

out vec3 vNormal;
out vec3 vColor;

void main() {
  vec3 world = aOffset + aPosition * aSize;
  vNormal = aNormal;
  vColor = aColor;
  gl_Position = uViewProjection * vec4(world, 1.0);
}`;

const FRAGMENT_SHADER = `#version 300 es
precision highp float;

in vec3 vNormal;
in vec3 vColor;

uniform vec3 uLightDirection;

out vec4 outColor;

void main() {
  vec3 normal = normalize(vNormal);
  float diffuse = max(dot(normal, uLightDirection), 0.0);
  float sky = 0.5 + 0.5 * normal.y;
  vec3 lit = vColor * (0.30 + 0.24 * sky + 0.62 * diffuse);
  outColor = vec4(lit, 1.0);
}`;

// Each instance record: offset (3 floats), size (3 floats), colour (3 floats).
const INSTANCE_STRIDE = 9 * 4;
const INSTANCE_FLOATS = 9;

export class VoxelRenderer {
  constructor(gl) {
    this.gl = gl;
    this.program = this.#createProgram(VERTEX_SHADER, FRAGMENT_SHADER);
    this.viewProjectionLocation = gl.getUniformLocation(this.program, 'uViewProjection');
    this.lightDirectionLocation = gl.getUniformLocation(this.program, 'uLightDirection');
    this.vao = gl.createVertexArray();
    this.cubeBuffer = gl.createBuffer();
    this.instanceBuffer = gl.createBuffer();
    this.count = 0;
    this.#setupGeometry();
  }

  #compile(type, source) {
    const gl = this.gl;
    const shader = gl.createShader(type);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS))
      throw new Error(`Shader compile failed: ${gl.getShaderInfoLog(shader)}`);
    return shader;
  }

  #createProgram(vertexSource, fragmentSource) {
    const gl = this.gl;
    const program = gl.createProgram();
    gl.attachShader(program, this.#compile(gl.VERTEX_SHADER, vertexSource));
    gl.attachShader(program, this.#compile(gl.FRAGMENT_SHADER, fragmentSource));
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS))
      throw new Error(`Program link failed: ${gl.getProgramInfoLog(program)}`);
    return program;
  }

  #setupGeometry() {
    const gl = this.gl;
    gl.bindVertexArray(this.vao);

    gl.bindBuffer(gl.ARRAY_BUFFER, this.cubeBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, VoxelRenderer.#cubeGeometry(), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 6 * 4, 0);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 6 * 4, 3 * 4);

    gl.bindBuffer(gl.ARRAY_BUFFER, this.instanceBuffer);
    gl.enableVertexAttribArray(2);
    gl.vertexAttribPointer(2, 3, gl.FLOAT, false, INSTANCE_STRIDE, 0);
    gl.vertexAttribDivisor(2, 1);
    gl.enableVertexAttribArray(3);
    gl.vertexAttribPointer(3, 3, gl.FLOAT, false, INSTANCE_STRIDE, 3 * 4);
    gl.vertexAttribDivisor(3, 1);
    gl.enableVertexAttribArray(4);
    gl.vertexAttribPointer(4, 3, gl.FLOAT, false, INSTANCE_STRIDE, 6 * 4);
    gl.vertexAttribDivisor(4, 1);

    gl.bindVertexArray(null);
  }

  /** Upload the list of boxes to draw. */
  setBoxes(boxes) {
    const gl = this.gl;
    const data = new Float32Array(boxes.length * INSTANCE_FLOATS);
    for (let index = 0; index < boxes.length; index++) {
      const box = boxes[index];
      const base = index * INSTANCE_FLOATS;
      data[base] = box.x;
      data[base + 1] = box.y;
      data[base + 2] = box.z;
      data[base + 3] = box.width;
      data[base + 4] = box.height;
      data[base + 5] = box.length;
      const shade = box.brightness / 255;
      data[base + 6] = (((box.colour >> 16) & 0xff) / 255) * shade;
      data[base + 7] = (((box.colour >> 8) & 0xff) / 255) * shade;
      data[base + 8] = ((box.colour & 0xff) / 255) * shade;
    }
    gl.bindBuffer(gl.ARRAY_BUFFER, this.instanceBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
    this.count = boxes.length;
  }

  /** Draw one frame for the camera and viewport. */
  render(camera, viewport) {
    const gl = this.gl;
    gl.clearColor(0.028, 0.042, 0.078, 1);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    if (this.count === 0) return;

    gl.enable(gl.DEPTH_TEST);
    gl.enable(gl.CULL_FACE);
    gl.cullFace(gl.BACK);
    gl.useProgram(this.program);
    gl.bindVertexArray(this.vao);
    gl.uniformMatrix4fv(this.viewProjectionLocation, false, camera.viewProjection(viewport.aspect));
    gl.uniform3f(this.lightDirectionLocation, 0.46, 0.81, 0.36);
    gl.drawArraysInstanced(gl.TRIANGLES, 0, 36, this.count);
    gl.bindVertexArray(null);
  }

  /** 36 vertices of a unit cube from (0,0,0) to (1,1,1), with outward normals. */
  static #cubeGeometry() {
    const faces = [
      { normal: [1, 0, 0], corners: [[1, 0, 0], [1, 1, 0], [1, 1, 1], [1, 0, 1]] },
      { normal: [-1, 0, 0], corners: [[0, 0, 0], [0, 0, 1], [0, 1, 1], [0, 1, 0]] },
      { normal: [0, 1, 0], corners: [[0, 1, 0], [0, 1, 1], [1, 1, 1], [1, 1, 0]] },
      { normal: [0, -1, 0], corners: [[0, 0, 0], [1, 0, 0], [1, 0, 1], [0, 0, 1]] },
      { normal: [0, 0, 1], corners: [[0, 0, 1], [1, 0, 1], [1, 1, 1], [0, 1, 1]] },
      { normal: [0, 0, -1], corners: [[0, 0, 0], [0, 1, 0], [1, 1, 0], [1, 0, 0]] }
    ];
    const data = new Float32Array(36 * 6);
    let offset = 0;
    const push = (corner, normal) => {
      data[offset++] = corner[0];
      data[offset++] = corner[1];
      data[offset++] = corner[2];
      data[offset++] = normal[0];
      data[offset++] = normal[1];
      data[offset++] = normal[2];
    };
    for (const face of faces) {
      const [a, b, c, d] = face.corners;
      push(a, face.normal);
      push(b, face.normal);
      push(c, face.normal);
      push(a, face.normal);
      push(c, face.normal);
      push(d, face.normal);
    }
    return data;
  }
}
