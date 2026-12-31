/**
 * GlbObjects — load .glb model files listed in a manifest and place them on
 * the terrain as splat objects.
 *
 * The manifest is a small JSON file (default models/objects.json):
 *   { "objects": [
 *       { "file": "model.glb", "x": 1.4, "z": -4.2, "heading": 0.3, "cellCm": 3 }
 *   ] }
 *
 * Put the .glb files in public/models/. Each object is voxelised once at
 * load time (see GlbVoxel.js) and its bottom is set on the ground at (x, z)
 * in metres. cellCm is optional: it is picked so the longest side is about
 * 150 cells. heading turns the model around the vertical axis, in radians.
 */
import { glbToVolume } from './GlbVoxel.js';

const baseUrl = path => new URL(path, document.baseURI || globalThis.location?.href || '').href;

/** True when a manifest entry has the fields an object needs. */
function validEntry(entry) {
  return entry && typeof entry.file === 'string' && entry.file.length > 0
    && Number.isFinite(entry.x) && Number.isFinite(entry.z);
}

/** Load every model in the manifest; missing files are skipped with a warning. */
export async function loadGlbObjects(world, manifest = 'models/objects.json') {
  let list;
  try {
    const response = await fetch(baseUrl(manifest));
    if (!response.ok) return [];
    list = await response.json();
  } catch {
    return [];
  }
  const entries = Array.isArray(list) ? list : Array.isArray(list?.objects) ? list.objects : [];
  const volumes = [];
  for (const entry of entries) {
    if (!validEntry(entry)) continue;
    try {
      const response = await fetch(baseUrl(`models/${entry.file}`));
      if (!response.ok) {
        console.warn(`Model ${entry.file} not found (${response.status})`);
        continue;
      }
      const buffer = await response.arrayBuffer();
      const volume = glbToVolume(buffer, {
        cellCm: Number.isFinite(entry.cellCm) ? entry.cellCm : undefined,
        heading: Number.isFinite(entry.heading) ? entry.heading : 0,
        x: entry.x,
        z: entry.z,
        groundY: world.groundTopAt(entry.x, entry.z)
      });
      if (volume.count > 0) volumes.push(volume);
    } catch (error) {
      console.warn(`Model ${entry.file} skipped:`, error);
    }
  }
  return volumes;
}
