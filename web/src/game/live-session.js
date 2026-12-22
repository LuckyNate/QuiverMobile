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
import {PER_METER, PERIOD, wrap} from '../engine/core/planck.js';
import {Player, SIZE} from '../engine/play/player.js';
import {WaterSettings} from '../engine/water/settings.js';
import {WaterVolume} from '../engine/water/water-volume.js';
import {WetPlanckPublisher} from '../engine/water/wet-plancks.js';

const HOME = SIZE - 3;

export class LiveSession {
  /**
   * @param {object} [options]
   * @param {World} [options.world] shared World
   * @param {ElevationField} [options.field] shared terrain height field
   * @param {WaterSettings} [options.settings] passive water settings
   * @param {number} [options.reach=160] terrain streaming reach in Plancks
   * @param {number} [options.budget=1] tiles built per streamer update
   */
  constructor({
    world = new World(),
    field = new ElevationField(),
    settings = new WaterSettings(),
    reach = 160,
    budget = 1
  } = {}) {
    this.world = world;
    this.field = field;
    this.settings = settings;
    this.source = new TerrainSource({world, field});
    this.streamer = new RegionStreamer({world, source: this.source, reach, budget});
    this.volume = new WaterVolume({world, settings});
    this.publisher = new WetPlanckPublisher({world, volume: this.volume});
    this.player = new Player({world});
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
