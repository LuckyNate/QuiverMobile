/**
 * LiveSession — headless state for the passive live sandbox.
 *
 * Owns the one shared World, the fixed terrain streamer, the passive water
 * volume and wet-Planck publisher, and the Player. The live shell
 * (game/passive-sandbox.js) attaches the new view classes to the same World.
 * No view or DOM code lives here, so the streaming and water publication can
 * be tested without a browser.
 *
 * The legacy sandbox (game/sandbox.js) stays in place until the new path has
 * parity with it.
 */
import {World} from '../engine/core/world.js';
import {ElevationField} from '../engine/core/elevation-field.js';
import {TerrainSource} from '../engine/core/terrain-source.js';
import {RegionStreamer} from '../engine/core/region-streamer.js';
import {PER_METER, PERIOD, LIMIT, WIDTH, CHUNK, wrap, tileHash} from '../engine/core/planck.js';
import {Player, SIZE} from '../engine/play/player.js';
import {WaterSettings} from '../engine/water/settings.js';
import {WaterVolume} from '../engine/water/water-volume.js';
import {WetPlanckPublisher} from '../engine/water/wet-plancks.js';
import {ColumnWaveSolver} from '../engine/water/column-waves.js';

const HOME = SIZE - 3;

export class LiveSession {
  /**
   * @param {object} [options]
   * @param {World} [options.world] shared World
   * @param {ElevationField} [options.field] shared terrain height field
   * @param {WaterSettings} [options.settings] passive water settings
   * @param {number} [options.reach=160] terrain streaming reach in Plancks
   * @param {number} [options.budget=1] tiles built per streamer update
   * @param {ColumnWaveSolver} [options.wave] columnar wave solver for the live water
   */
  constructor({
    world = new World(),
    field = new ElevationField(),
    settings = new WaterSettings(),
    reach = 160,
    budget = 1,
    wave = null
  } = {}) {
    this.world = world;
    this.field = field;
    this.settings = settings;
    this.source = new TerrainSource({world, field});
    this.streamer = new RegionStreamer({world, source: this.source, reach, budget});
    this.wave = wave ?? new ColumnWaveSolver({seaLevel: settings.seaLevel});
    if (typeof this.wave.follow !== 'function' || typeof this.wave.offset !== 'function')
      throw new TypeError('LiveSession wave must be a column wave solver');
    this.volume = new WaterVolume({world, settings, wave: this.wave});
    this.publisher = new WetPlanckPublisher({world, volume: this.volume});
    this.player = new Player({world});
    /** Streamer version whose terrain floors are already loaded in the wave window. */
    this.waveFloorVersion = -1;
    /** Configured wind strength of the solver, restored when the player is near the sea. */
    this.waveWind = typeof this.wave.wind === 'number' ? this.wave.wind : 0;
    /** Seconds between publishing quantized wave tops to the World and views. */
    this.wavePublishInterval = 0.05;
    this.wavePublishTimer = 0;
    /** Published tiles that may still carry a raised or lowered wave top. */
    this.waveTiles = new Set();
    /** Terrain and water changes waiting for the view shell to apply. */
    this.changes = [];
    /**
     * Visual far-water query for OverlayView caps. Loaded columns read the
     * passive volume; unloaded columns fall back to the shared ElevationField
     * the same way the far terrain patches do. It stores nothing.
     */
    this.farWater = {
      dirty: this.volume.dirty,
      occupied: (x, y, z) => {
        if (this.volume.occupied(x, y, z)) return true;
        return y < this.settings.seaLevel && this.field.height(x, z) <= y;
      }
    };
  }

  /**
   * Stream terrain and passive water around a horizontal position in metres.
   * Terrain installs and removes happen in the shared World through the
   * streamer; the publisher then adds or removes the same tiles' wet Plancks.
   * @returns {Array<{type:'add'|'remove',id:number,tile:object}>} this update's changes
   */
  update(x, z) {
    const px = wrap(x * PER_METER, PERIOD);
    const pz = wrap(z * PER_METER, PERIOD);
    this.streamer.update(px, pz);
    const changes = this.streamer.changes;
    this.publisher.apply(changes);
    if (changes.length) this.changes.push(...changes);
    return changes;
  }

  /** Drain the changes queued since the last call, for the view shell. */
  takeChanges() {
    const changes = this.changes;
    this.changes = [];
    return changes;
  }

  /** Terrain floor in Plancks for a horizontal Planck column from the loaded tile. */
  floorColumn(x, z) {
    const wx = wrap(x, PERIOD), wz = wrap(z, PERIOD);
    const tile = this.streamer.tileAt(wx, wz);
    if (!tile) return -LIMIT;
    return tile.heights[(wx - tile.x) + WIDTH * (wz - tile.z)];
  }

  /**
   * Advance the columnar water waves and update the shared World's water
   * Mixels for the loaded tiles the wave window touches. `body` is the
   * player's Planck-unit water body; without one the wind still makes waves
   * on wet columns in the window.
   * @returns {number} number of published tiles whose water Mixels changed
   */
  stepWater(dt, body = this.player.waterBody) {
    const x = body ? body.x : Math.floor(wrap(this.player.x * PER_METER, PERIOD));
    const z = body ? body.z : Math.floor(wrap(this.player.z * PER_METER, PERIOD));
    const reload = this.waveFloorVersion !== this.streamer.version;
    this.wave.follow(x, z, (cx, cz) => this.floorColumn(cx, cz), reload);
    this.waveFloorVersion = this.streamer.version;
    // Wind only blows near sea level; high above the sea the water settles.
    let nearSea = true;
    if (this.waveWind > 0) {
      nearSea = !body || body.feet < this.settings.seaLevel + 200;
      this.wave.wind = nearSea ? this.waveWind : 0;
    }
    this.wave.advance(dt, body);
    // Quantized wave tops change tiles and World Mixels; publish at 20 Hz so
    // the view and octree stay smooth while the solver still runs per frame.
    this.wavePublishTimer += dt;
    if (this.wavePublishTimer < this.wavePublishInterval) return 0;
    this.wavePublishTimer %= this.wavePublishInterval;
    if (!this.wave.wetCount && !this.waveTiles.size) return 0;
    if (!nearSea && !this.wave.active && !this.waveTiles.size) return 0;
    const {minX, maxX, minZ, maxZ} = this.wave.bounds();
    const current = new Set();
    for (let i = Math.floor(minX / WIDTH); i <= Math.floor(maxX / WIDTH); i++)
      for (let k = Math.floor(minZ / CHUNK); k <= Math.floor(maxZ / CHUNK); k++)
        current.add(tileHash(i, k));
    let changed = 0;
    const refreshId = id => {
      if (this.publisher.published.has(id) && this.publisher.refresh(id)) changed++;
    };
    for (const id of current) refreshId(id);
    // Tiles the moving window just left must drop their wave tops back to baseline.
    for (const id of this.waveTiles) if (!current.has(id)) refreshId(id);
    this.waveTiles = this.wave.active || changed > 0 ? current : new Set();
    return changed;
  }

  /**
   * Stream around the home corner until the tile under the player is loaded,
   * then place the player on solid ground. The queued changes are left for
   * takeChanges().
   */
  home() {
    const px = wrap(HOME * PER_METER, PERIOD);
    const pz = wrap(HOME * PER_METER, PERIOD);
    let guard = 0;
    while (!this.streamer.tileAt(px, pz) && guard++ < 1024) {
      const version = this.streamer.version;
      this.update(HOME, HOME);
      if (this.streamer.pendingCount === 0 && this.streamer.version === version) break;
    }
    this.player.home();
    return this;
  }
}
