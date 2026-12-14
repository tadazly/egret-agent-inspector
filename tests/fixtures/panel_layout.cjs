// 可选的 Chrome 布局回归。环境需已有 playwright-core 和 Chrome，无需启动游戏或安装扩展。
// node tests/fixtures/panel_layout.cjs
const { chromium } = require("playwright-core");
const { pathToFileURL } = require("node:url");
const path = require("node:path");
const assert = require("node:assert/strict");
const test = require("node:test");

test("深层长名可在窄面板中独立切换，滚动后保持准确命中", async () => {
    const browser = await chromium.launch({ channel: "chrome", headless: true, args: ["--disable-extensions"] });
    try {
        const page = await browser.newPage({viewport: {width: 700, height: 510}, deviceScaleFactor: 1.5});
        const errors = [];
        page.on("pageerror", e => errors.push(e.message));
        await page.addInitScript(() => {
            window.changes = [];
            window.selections = [];
            // 仅替代扩展后台消息传递，DOM、样式、虚拟列表和事件均使用真实面板。
            window.chrome.runtime = {connect: () => ({
                onMessage: {addListener(fn) { window.receive = fn; }},
                postMessage({data, id}) {
                    if (data.name === "applyChange") {
                        changes.push([data.hash, data.value]);
                        window.receive({id, data: {success: true, result: data.value}});
                    }
                    if (data.name === "showTreeSelection" && !data.isHover) selections.push(data.data);
                }
            })};
        });
        const html = path.resolve(__dirname, "../../plugins/egret-agent-inspector/extension/ipt/panel/index.html");
        await page.goto(pathToFileURL(html).href);
        await page.waitForFunction(() => window.mainPanel?.treePanel?.container?.length);
        await page.evaluate(() => {
            document.querySelector("#changes").style.display = "none";
            const T = egret.devtool.TreeNode;
            function node(i, mesh = false) {
                return Object.assign(new T(), {
                    name: mesh ? "THREE.Mesh" : "THREE.Group",
                    memberName: mesh ? "轮廓 · 独立金甲 · 褐断口与折金边 <test> " + i : "group" + i,
                    rawHash: -i-2, show: !mesh, visible: true, isThree: true, hasChildren: !mesh,
                    icon: mesh ? " " : "-"
                });
            }
            const root = node(0);
            let at = root;
            for (let i = 1; i < 48; i++) {
                const next = node(i);
                at._children.push(next);
                at = next;
            }
            for (let i = 48; i < 600; i++) at._children.push(node(i, true));
            window.receive({data: {name: "updateTree", data: T.toFlat(root)}});
            document.querySelector("#nodes").scrollTop = 16 * 300;
        });
        const row = page.locator("#nodes .display-object").filter({hasText: "<test> 300"});
        const toggle = row.locator(".toggle");
        await row.waitFor({state: "visible"});
        for (const width of [700, 370, 260, 700]) {
            await page.setViewportSize({width, height: 510});
            await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
            const metrics = await row.evaluate(r => {
                const nodes = document.querySelector("#nodes");
                const label = r.querySelector(".node");
                const input = r.querySelector(".toggle");
                const box = input.getBoundingClientRect();
                const row = r.getBoundingClientRect();
                const right = nodes.getBoundingClientRect().left + nodes.clientWidth;
                return {
                    height: row.height, overflow: nodes.scrollWidth - nodes.clientWidth,
                    fits: box.top >= row.top && box.bottom <= row.bottom && box.right <= right && right <= innerWidth &&
                          label.getBoundingClientRect().right <= box.left && box.width === 14,
                    clickable: document.elementFromPoint(box.x + box.width/2, box.y + box.height/2) === input,
                    clipped: label.scrollWidth > label.clientWidth && getComputedStyle(label).textOverflow === "ellipsis",
                    fullName: label.title === label.textContent && label.title.includes("<test> 300 : THREE.Mesh"),
                    virtual: nodes.querySelectorAll(".display-object").length < 60 && nodes.scrollHeight === 600 * 16
                };
            });
            assert.deepEqual(metrics, {
                height: 16, overflow: 0, fits: true, clickable: true, clipped: true, fullName: true, virtual: true
            });
            await toggle.click();
            assert.equal(await toggle.isChecked(), false);
            await toggle.click();
            assert.equal(await toggle.isChecked(), true);
        }
        assert.deepEqual(await page.evaluate(() => changes),
            Array.from({length: 4}, () => [[-302,false],[-302,true]]).flat());
        assert.deepEqual(await page.evaluate(() => selections), []);
        await row.locator(".node").click();
        assert.deepEqual(await page.evaluate(() => selections), [-302]);
        await page.locator("#nodes").evaluate(n => { n.scrollTop = 0; });
        await row.waitFor({state: "detached"});
        const firstIcon = page.locator("#nodes .icon").first();
        await firstIcon.click();
        assert.equal(await page.locator("#nodes .display-object").count(), 1);
        assert.deepEqual(errors, []);
    } finally {
        await browser.close();
    }
});
