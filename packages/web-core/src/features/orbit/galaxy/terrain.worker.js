import { terrain } from './terrain.js';
self.onmessage = ({ data }) => {
  const tex = terrain(
    data,
    data.index + 1,
    data.hd ? 1024 : 256,
    data.hd ? 512 : 128
  );
  self.postMessage(
    { ...data, tex },
    Object.values(tex).map((v) => v.buffer)
  );
};
