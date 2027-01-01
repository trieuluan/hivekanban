// Run against a local project with at least one active Crew workspace.
import assert from "node:assert/strict";
const { launch } = await import(
  process.env.HIVEKANBAN_BROWSER_DRIVER ?? "./cdp.mjs"
);

const url = new URL(
  "/operations/orbit",
  process.argv[2] ?? "http://localhost:3001",
);
const { page, close } = await launch();
async function press(selector) {
  const button = "document.querySelector(" + JSON.stringify(selector) + ")";
  await page.waitFor("!!" + button);
  await page.evaluate(button + ".click()");
}
try {
  await page.goto(url.href);
  await press(".g2-hangar button");
  await press(".g2-office");
  await press(".orbit-skip");
  await page.waitFor(
    '!!document.querySelector(".valley-map[data-workspace]") && !!document.querySelector(".lf-session .ship-chat, .lf-session [data-tab], .lf-session .hd-permission, .lf-session > :not(.lf-loading)")',
  );
  const workspace = 'document.querySelector(".valley-map")?.dataset.workspace';
  const id = await page.evaluate(workspace);
  assert.ok(id);
  for (const width of [1400, 390, 1024]) {
    await page.send("Emulation.setDeviceMetricsOverride", {
      width,
      height: 826,
      mobile: false,
      deviceScaleFactor: 1,
    });
    await page.evaluate(
      "new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve(true))))",
    );
    assert.equal(await page.evaluate(workspace), id);
    assert.ok(
      await page.evaluate(
        '(()=>{const r=document.querySelector(".ob-radio")?.getBoundingClientRect();return r && r.left>=0 && r.right<=innerWidth && r.bottom<=innerHeight})()',
      ),
    );
  }
  for (const [index, tab] of [
    [2, "progress"],
    [3, "core"],
    [1, "chat"],
  ]) {
    await press(".lf-tabs button:nth-child(" + index + ")");
    await page.waitFor(
      'document.querySelector(".lf-session")?.dataset.tab === ' +
        JSON.stringify(tab),
    );
  }
  await press('[title^="Galaxy"]');
  await page.waitFor(
    '!!document.querySelector(".g2-hangar") && !document.querySelector(".valley-map")',
  );
  assert.deepEqual(page.errors, []);
  console.log("PASS: Office, Radio resizing and tabs, return to Galaxy");
} finally {
  await close();
}
