/**
 * CharacterRenderer — draws the posed avatar triangles in the terrain's WebGL2
 * surface. It shares the VoxelRenderer depth buffer, so hills and blocks hide
 * the character correctly. Face normals come from position derivatives for a
 * flat, low-poly look that matches the avatar models.
 */

const VERTEX_SHADER = `#version 300 es
layout(location = 0) in vec3 aPosition;

uniform mat4 uViewProjection;

out vec3 vWorldPosition;

void main() {
  vWorldPosition = aPosition;
  gl_Position = uViewProjection * vec4(aPosition, 1.0);
}`;

const FRAGMENT_SHADER = `#version 300 es
precision highp float;

in vec3 vWorldPosition;

uniform vec3 uColour;
uniform vec3 uLightDirection;
uniform vec3 uEye;

out vec4 outColor;

void main() {
  vec3 normal = cross(dFdx(vWorldPosition), dFdy(vWorldPosition));
  if (dot(normal, normal) < 1e-12) {
    normal = vec3(0.0, 1.0, 0.0);
  } else {
    normal = normalize(normal);
  }
  vec3 viewDirection = normalize(uEye - vWorldPosition);
  if (dot(normal, viewDirection) < 0.0) normal = -normal;

  vec3 light = normalize(uLightDirection);
  float diffuse = max(dot(normal, light), 0.0);
  float sky = 0.5 + 0.5 * normal.y;
  vec3 lit = uColour * (0.42 + 0.22 * sky + 0.56 * diffuse);
  outColor = vec4(lit, 1.0);
}`;

export class CharacterRenderer {
  constructor(gl) {
    this.gl = gl;
    this.program = this.#createProgram(VERTEX_SHADER, FRAGMENT_SHADER);
    this.viewProjectionLocation = gl.getUniformLocation(this.program, 'uViewProjection');
    this.lightDirectionLocation = gl.getUniformLocation(this.program, 'uLightDirection');
    this.eyeLocation = gl.getUniformLocation(this.program, 'uEye');
    this.colourLocation = gl.getUniformLocation(this.program, 'uColour');
    this.vao = gl.createVertexArray();
    this.vertexBuffer = gl.createBuffer();
    gl.bindVertexArray(this.vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.vertexBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(0), gl.DYNAMIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 0, 0);
    gl.bindVertexArray(null);
    gl.bindBuffer(gl.ARRAY_BUFFER, null);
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

  /** Draw the avatar on top of the rendered terrain with depth testing. */
  render(avatar, camera, viewport) {
    if (!avatar || avatar.triangleOrder.length === 0) return;
    const gl = this.gl;
    gl.useProgram(this.program);
    gl.bindVertexArray(this.vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.vertexBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, avatar.position, gl.DYNAMIC_DRAW);

    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LEQUAL);
    gl.depthMask(true);
    gl.disable(gl.CULL_FACE);
    gl.disable(gl.BLEND);

    gl.uniformMatrix4fv(this.viewProjectionLocation, false, camera.viewProjection(viewport.aspect));
    gl.uniform3f(this.lightDirectionLocation, 0.46, 0.81, 0.36);
    gl.uniform3fv(this.eyeLocation, camera.eye);
    for (const batch of avatar.drawRanges) {
      const i = batch.materialIndex * 3;
      gl.uniform3f(this.colourLocation, avatar.palette[i], avatar.palette[i + 1], avatar.palette[i + 2]);
      gl.drawArrays(gl.TRIANGLES, batch.start, batch.count);
    }
    gl.bindBuffer(gl.ARRAY_BUFFER, null);
    gl.bindVertexArray(null);
  }
}
