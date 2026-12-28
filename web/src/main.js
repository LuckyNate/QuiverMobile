// QuiverMobile game entry point.

class Game {
  constructor(root) {
    this.root = root;
  }

  start() {
    this.root.textContent = 'QuiverMobile';
  }
}

new Game(document.getElementById('app')).start();
