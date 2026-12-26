import {defineConfig} from 'vite';
import {fileURLToPath} from 'node:url';
export default defineConfig({
  base:'./',
  worker:{format:'es'},
  build:{
    target:'es2022',
    rollupOptions:{
      input:{
        main:fileURLToPath(new URL('./index.html', import.meta.url)),
        v020:fileURLToPath(new URL('./v020.html', import.meta.url))
      }
    }
  }
});
