import mesh from './station.mesh?raw';
// Refined geometry, pre-lit. Each triangle stores three positions and a
// normal (signed 16-bit fixed point), followed by a little-endian RGBA pixel.
function bake3(encoded) {
  const bytes = Uint8Array.from(atob(encoded), (c) => c.charCodeAt(0));
  const view = new DataView(bytes.buffer);
  let offset = 0;
  function component() {
    const x = view.getInt16(offset, true);
    offset += 2;
    return x / 3500;
  }
  function vector() {
    return { x: component(), y: component(), z: component() };
  }
  const faces = [];
  while (offset < bytes.length) {
    const v = [vector(), vector(), vector()],
      n = vector();
    faces.push({ v, n, color: view.getUint32(offset, true) });
    offset += 4;
  }
  const canvas = document.createElement('canvas'),
    ctx = canvas.getContext('2d');
  let key = '',
    data,
    zbuf,
    pixels;
  const point = new Float32Array(9);
  return (yaw, pitch, size, r) => {
    const tag = [yaw.toFixed(3), pitch.toFixed(3), size].join();
    if (tag === key) return canvas;
    key = tag;
    if (canvas.width !== size || !data) {
      canvas.width = canvas.height = size;
      data = ctx.createImageData(size, size);
      zbuf = new Float32Array(size * size);
      pixels = new Uint32Array(data.data.buffer);
    }
    pixels.fill(0);
    zbuf.fill(-100);
    const cy = Math.cos(yaw),
      sy = Math.sin(yaw),
      cp = Math.cos(pitch),
      sp = Math.sin(pitch),
      f = size / 2 / r;
    for (const face of faces) {
      const { n, v, color } = face;
      if ((-sy * n.x + cy * n.z) * cp + sp * n.y <= 0) continue;
      for (let i = 0; i < 3; i++) {
        const { x, y, z } = v[i],
          front = z * cy - x * sy;
        point[3 * i] = size / 2 + (x * cy + z * sy) * f;
        point[3 * i + 1] = size / 2 + (front * sp - y * cp) * f;
        point[3 * i + 2] = front * cp + y * sp;
      }
      const ax = point[0],
        ay = point[1],
        az = point[2],
        bx = point[3],
        by = point[4],
        cx = point[6],
        cyy = point[7];
      const dx = bx - ax,
        dy = by - ay,
        ex = cx - ax,
        ey = cyy - ay,
        det = dx * ey - dy * ex;
      if (Math.abs(det) < 0.001) continue;
      const lo = Math.max(0, Math.ceil(Math.min(ax, bx, cx))),
        hi = Math.min(size - 1, Math.max(ax, bx, cx)),
        bottom = Math.min(size - 1, Math.max(ay, by, cyy));
      const du = ey / det,
        dv = -dy / det,
        dz = point[5] - az,
        ez = point[8] - az;
      for (
        let y = Math.max(0, Math.ceil(Math.min(ay, by, cyy)));
        y <= bottom;
        y++
      ) {
        let u = (lo - ax) * du - ((y - ay) * ex) / det,
          v = (lo - ax) * dv + ((y - ay) * dx) / det;
        for (
          let x = lo, k = y * size + x;
          x <= hi;
          x++, k++, u += du, v += dv
        ) {
          if (u < -0.00001 || v < -0.00001 || u + v > 1.00001) continue;
          const z = az + dz * u + ez * v;
          if (z > zbuf[k]) {
            pixels[k] = color;
            zbuf[k] = z;
          }
        }
      }
    }
    ctx.putImageData(data, 0, 0);
    return canvas;
  };
}

export function makeAssets() {
  const [station, ...ships] = mesh.trim().split('\n');
  return {
    draw: bake3(station),
    ships: ships.map((s) => bake3(s)(0, 1.04, 72, 1.13)),
  };
}
