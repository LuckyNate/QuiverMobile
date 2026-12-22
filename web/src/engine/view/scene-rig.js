/**
 * SceneRig — the render stack for the new view.
 *
 * Owns the WebGL2 renderer, the camera, the scene, the sky dome, the lights
 * and the fog. It holds no world state. Terrain, water and overlay views add
 * their meshes to `rig.scene` and read `rig.camera`; the shell calls `resize`
 * on a window resize and `draw` once per frame with the player position (in
 * metres) and the look angles.
 *
 * The setup values and sky shader match the working view
 * (engine/render/sandbox-view.js) so the new path draws the same sky, fog and
 * light before the live path is switched over. Parity is checked in
 * test/view/view-parity.test.js.
 */
import * as T from 'three';

/** Distance in metres where the haze starts and reaches full fog. */
export const HAZE = 160;
export const RANGE = 256;

export class SceneRig {
  /**
   * @param {object} [options]
   * @param {HTMLCanvasElement} [options.canvas] canvas for the WebGL renderer
   * @param {object} [options.renderer] prebuilt renderer (tests pass a stub)
   */
  constructor({canvas = null, renderer = null} = {}) {
    if (!renderer) {
      if (!canvas) throw new TypeError('SceneRig needs a canvas or a renderer');
      renderer = new T.WebGLRenderer({
        canvas, antialias: true, stencil: true, powerPreference: 'high-performance'
      });
      renderer.setPixelRatio(Math.min(devicePixelRatio, 1.6));
    }
    this.renderer = renderer;
    this.camera = new T.PerspectiveCamera(68, 1, .035, 660);
    this.scene = new T.Scene();
    this.scene.background = new T.Color(0xc4e2ed);
    this.scene.fog = new T.Fog(0xc4e2ed, HAZE, RANGE);
    this.scene.add(new T.HemisphereLight(0xfff8ec, 0xaba3a4, 1.7));
    const sun = new T.DirectionalLight(0xffefd3, 2.05);
    sun.position.set(-7, 11, 3);
    this.sun = sun;
    this.scene.add(sun);
    const sky = new T.Mesh(new T.SphereGeometry(370, 32, 20), new T.ShaderMaterial({
      side: T.BackSide, depthWrite: false,
      vertexShader: `varying vec3 v; void main(){v=position;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}`,
      fragmentShader: `varying vec3 v;void main(){
        vec3 d=normalize(v);
        vec3 c=mix(vec3(.552,.761,.847),vec3(.09,.36,.71),smoothstep(0.,.76,d.y));
        float a=max(0.,dot(d,normalize(vec3(-.75,.36,-.55))));
        gl_FragColor=vec4(c+vec3(1.,.87,.6)*(.27*pow(a,40.)+smoothstep(.99945,.99955,a)),1.);
        #include <colorspace_fragment>
       }`
    }));
    sky.renderOrder = -1;
    this.sky = sky;
    this.scene.add(sky);
  }

  /** Set the camera and sky to a player position in metres and look angles. */
  pose(position, yaw, pitch) {
    const c = this.camera;
    c.position.copy(position);
    c.rotation.set(pitch, yaw, 0, 'YXZ');
    this.sky.position.copy(position);
  }

  /** Resize the view to width x height pixels. */
  resize(width = globalThis.innerWidth, height = globalThis.innerHeight) {
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(width, height);
  }

  /** Draw the scene from the current camera pose. */
  render() { this.renderer.render(this.scene, this.camera); }

  /** Pose the camera and draw in one call. */
  draw(position, yaw, pitch) {
    this.pose(position, yaw, pitch);
    this.render();
  }
}
