/**
 * AvatarPicker — the character selection panel shared with BoxelEngine.
 *
 * It shows the same eight Quaternius avatars and their preview images. A
 * selection loads the avatar and hands it to the game at once, so clothing
 * colour changes update the world character behind the panel. Enter world
 * closes the panel and starts third-person control.
 */
import { AVATAR_CHOICES, Avatar } from './Avatar.js';

const COLOUR_GROUPS = [
  ['top', 'avatarTop'],
  ['bottom', 'avatarBottom'],
  ['shoes', 'avatarShoes']
];

export class AvatarPicker {
  constructor({ root, getCurrent, onSelect, onOpen, onEnter, onError }) {
    this.root = root;
    this.getCurrent = getCurrent;
    this.onSelect = onSelect;
    this.onOpen = onOpen;
    this.onEnter = onEnter;
    this.onError = onError;
    this.list = root.querySelector('#avatarChoices');
    this.status = root.querySelector('#avatarStatus');
    this.start = root.querySelector('#avatarStart');
    this.reset = root.querySelector('#avatarReset');
    this.colours = {};
    for (const [key, id] of COLOUR_GROUPS) this.colours[key] = root.querySelector(`#${id}`);
    this.buttons = new Map();
    this.revision = 0;
    this.loading = false;
    this.prepareTimer = 0;

    const base = document.baseURI || globalThis.location?.href || '';
    for (const choice of AVATAR_CHOICES) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'avatarChoice';
      button.setAttribute('aria-pressed', 'false');
      const image = document.createElement('img');
      image.src = new URL(`avatars/${choice.id}.webp`, base).href;
      image.alt = '';
      image.loading = 'eager';
      image.draggable = false;
      const label = document.createElement('span');
      label.textContent = choice.name;
      button.append(image, label);
      button.addEventListener('click', () => this.#choose(choice, button));
      this.buttons.set(choice.id, button);
      this.list.append(button);
    }

    for (const [key, input] of Object.entries(this.colours)) {
      input.addEventListener('input', event => {
        this.getCurrent()?.recolor(key, event.target.value);
      });
    }
    this.reset.addEventListener('click', () => {
      const current = this.getCurrent();
      if (!current) return;
      current.resetColors();
      this.#refreshColours();
    });
    this.start.addEventListener('click', () => {
      if (this.loading || !this.getCurrent()) return;
      this.close();
    });
  }

  get isOpen() { return !this.root.hidden; }

  open() {
    this.root.hidden = false;
    const current = this.getCurrent();
    this.loading = false;
    this.#syncButtons(current?.id ?? null);
    this.#refreshColours();
    this.onOpen?.();
    if (current) {
      this.#syncReady();
    } else {
      this.start.disabled = true;
      this.status.textContent = 'Select one of the eight avatars.';
    }
  }

  close() {
    this.#stopPrepare();
    this.root.hidden = true;
    this.start.blur();
    this.onEnter?.();
  }

  /**
   * Keep Enter world disabled until every pose frame of the current avatar
   * is baked. The game bakes in small slices behind the picker, so entering
   * early would leave walking to voxelize poses on demand and hitch.
   */
  #syncReady() {
    this.#stopPrepare();
    const current = this.getCurrent();
    if (this.loading) return;
    if (!current) {
      this.start.disabled = true;
      return;
    }
    if (current.warmDone !== false) {
      this.start.disabled = false;
      this.status.textContent = 'Choose clothing colours or keep the originals.';
      return;
    }
    const update = () => {
      const avatar = this.getCurrent();
      if (!avatar) return;
      if (avatar.warmDone !== false) {
        this.#stopPrepare();
        this.start.disabled = this.loading;
        this.status.textContent = 'Choose clothing colours or keep the originals.';
        return;
      }
      const percent = Math.round((avatar.warmProgress ?? 0) * 100);
      this.start.disabled = true;
      this.status.textContent = `Preparing poses… ${percent}%`;
    };
    update();
    this.prepareTimer = setInterval(update, 100);
  }

  #stopPrepare() {
    if (this.prepareTimer) {
      clearInterval(this.prepareTimer);
      this.prepareTimer = 0;
    }
  }

  async #choose(choice, button) {
    const current = this.getCurrent();
    if (current && current.id === choice.id) {
      this.revision++;
      this.loading = false;
      this.#syncButtons(choice.id);
      this.#refreshColours();
      this.#syncReady();
      return;
    }

    const revision = ++this.revision;
    this.loading = true;
    this.#stopPrepare();
    this.start.disabled = true;
    this.#syncButtons(choice.id);
    this.status.textContent = `Loading ${choice.name}…`;
    try {
      const avatar = await Avatar.load(choice.id, choice.name);
      if (revision !== this.revision) {
        avatar.dispose();
        return;
      }
      this.loading = false;
      this.onSelect(avatar);
      this.#refreshColours();
      this.#syncReady();
    } catch (error) {
      if (revision !== this.revision) return;
      this.loading = false;
      this.#stopPrepare();
      const fallback = this.getCurrent();
      this.#syncButtons(fallback?.id ?? null);
      this.start.disabled = !fallback;
      this.#refreshColours();
      this.status.textContent = 'Could not load this character. Tap to retry.';
      this.onError?.(error);
      console.error(error);
    }
  }

  #syncButtons(selectedId) {
    for (const [id, button] of this.buttons) {
      button.setAttribute('aria-pressed', String(id === selectedId));
    }
  }

  #refreshColours() {
    const current = this.getCurrent();
    for (const [key, input] of Object.entries(this.colours)) {
      const colour = current?.groupColor(key) ?? null;
      input.disabled = !colour;
      input.value = colour ?? '#444444';
    }
    this.reset.disabled = !current;
  }
}
