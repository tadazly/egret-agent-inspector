const {test} = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const fs = require("node:fs");
const path = require("node:path");

function fixture() {
    const stage = node(1, "stage");
    Object.assign(stage, { stage, stageWidth: 800, stageHeight: 400 });
    function node(hashCode, name, parent) {
        const o = { hashCode, name, parent, visible: true, alpha: 1, touchEnabled: true, children: [],
            get numChildren() { return this.children.length; },
            getChildAt(i) { return this.children[i]; },
            getTransformedBounds(target) { return { x: target === this ? 0 : 621, y: 0, width: 20, height: 10 }; },
            localToGlobal(x, y) { return {x: x + 110, y: y + 70}; },
            globalToLocal(x, y) { return {x: x - 100, y: y - 50}; }
        };
        if (parent) { parent.children.push(o); o.stage = parent.stage; }
        return o;
    }
    const root = node(2, "nameplate", stage), button = node(3, "btn_info", root);
    const hud = node(4, "btn_hud", stage);
    const detached = node(5, "independent");
    const points = [];
    let blocked = false, planes = [];
    stage.$touchHandler = { findTarget() { return blocked ? hud : stage; },
        onTouchBegin(x, y) { points.push([x, y]); },
        onTouchEnd(x, y) { points.push([x, y]); } };
    // 视口对应舞台 (100, 50) 到 (500, 250)，局部 (0,0) 到 (200,100)。
    const mat = { elements: [.01,0,0,0, 0,.02,0,0, 0,0,1,0, -1,1,0,1],
        clone() { return this; }, multiply() { return this; } };
    const view = { anchor: root, viewport: {x:200, y:100, width:800, height:400},
        camera: { projectionMatrix: mat },
        scene: { traverseVisible(fn) { for (const p of planes) fn(p); } } };
    const plane = { root, id:55, isEgretCanvas:true, displayMatrix:{a:1,b:0,c:0,d:1,tx:5,ty:10} };
    planes = [plane, {...plane, id:66, root:detached}];
    const surface = { width:1600, height:800, getBoundingClientRect() { return {left:8,top:16,width:400,height:200}; } };
    const adapter = { mode:"direct", revision:"187", stats:{frames:10, uiDraws:5},
        renderer:{domElement:surface, info:{memory:{geometries:7,textures:3}}},
        screenCanvas:{root:stage}, getActiveViews(){return [view];},
        hitTest(x,y,hit) { return hit===hud ? hud : (x>=130&&x<=170&&y>=110&&y<=130 ? button : hit); } };
    const w = { addEventListener(){}, removeEventListener(){}, egret:{lifecycle:{stage}},
        e3a:adapter, devicePixelRatio:2, innerWidth:400,innerHeight:200 };
    const ctx = vm.createContext({window:w,document:{querySelector(){return null;},documentElement:{clientLeft:0,clientTop:0}},
        performance:{now:()=>100},location:{href:"https://game.test/"},setTimeout,clearTimeout});
    for(const file of ["e3a.js","pageAgent.js"])
        vm.runInContext(fs.readFileSync(path.join(path.dirname(process.argv[2]),file),"utf8"),ctx);
    async function call(name, params={}) {
        const r = await w.__egretInspectorMcp.call(name,params);
        if(!r.ok)throw Error(r.error);
        return JSON.parse(JSON.stringify(r.result));
    }
    return {call, w, mat, plane, points, block() { blocked = true; }, remove() { planes=[]; }};
}

test("e3a 以主画布为准，按相机和显示矩阵定位并点击，HUD 遮挡时拒绝", async () => {
    const {call,points,block,mat} = fixture();
    const status = await call("status");
    assert.equal(status.stageFound,true);
    assert.equal(status.displayObjectCount,5);
    assert.equal(status.e3a.worldCanvases,2);
    const stats = await call("runtimeStats");
    assert.equal(stats.e3a.uiDraws,5);
    assert.equal(stats.e3a.textures,3);
    assert.equal(stats.egret.displayObjects,5);
    const {total,results:[btn]} = await call("find",{name:"btn_info"});
    assert.equal(total,1);
    assert.equal(btn.e3a.rootHash,2);
    assert.deepEqual(btn.stageRect,{x:130,y:110,width:40,height:20});
    assert.deepEqual(btn.screenRect,{x:73,y:71,width:20,height:10,centerX:83,centerY:76});
    assert.equal((await call("hitTest",{clientX:83,clientY:76})).target.hash,3);
    await call("tap",{hash:3,holdMs:0});
    assert.deepEqual(points,[[150,120],[150,120]]);
    block();
    await assert.rejects(call("tap",{hash:3}),/遮挡/);
    assert.equal(points.length,2);
    mat.elements[12] += .25;
    assert.equal((await call("getNode",{hash:3})).stageRect.x,180);
});

test("透视平面经过裁剪，完全出画不回退原舞台位置，卸载后清除独立根",async()=>{
    const {call,mat,remove,plane} = fixture();
    const tree=await call("getTree",{depth:2});
    assert.deepEqual(tree.tree.children.map(o=>o.hash),[2,4,5]);
    assert.equal((await call("getNode",{hash:5})).onStageVisible,true);
    plane.width=22;plane.height=100;
    assert.equal((await call("getNode",{hash:3})).stageRect.width,14);
    mat.elements[15]=2;
    assert.equal((await call("getNode",{hash:3})).stageRect.width,7);
    mat.elements[15]=-1;
    assert.equal((await call("getNode",{hash:3})).stageRect,null);
    await assert.rejects(call("tap",{hash:3}),/边界/);
    remove();
    await assert.rejects(call("getNode",{hash:5}),/未找到/);
    assert.equal((await call("getNode",{hash:3})).stageRect.x,621);
});

test("未启动 Three 时保留检测，普通 Egret 不读取 e3a renderer",async()=>{
    const {call,w} = fixture();
    Object.defineProperty(w.e3a,"renderer",{get(){throw Error("尚未启动");}});
    w.e3a.screenCanvas=null;
    assert.equal((await call("status")).stageFound,true);
    w.e3a.mode="legacy";
    assert.equal((await call("runtimeStats")).e3a,undefined);
    assert.equal((await call("getNode",{hash:3})).stageRect.x,621);
});

test("主画布有偏移且 backing 像素取整时，按舞台矩阵反算",async()=>{
    const {call,w} = fixture();
    w.e3a.renderer.domElement.width=1601;
    w.e3a.screenCanvas.displayMatrix={a:2,b:0,c:0,d:2,tx:30,ty:10};
    assert.deepEqual((await call("getNode",{hash:3})).stageRect,{x:115,y:105,width:40,height:20});
});

test("使用画布注册表时不遍历模型，过滤脱离场景、父级隐藏和相机层不匹配的平面", async()=>{
    const {call, w, plane} = fixture();
    const view = w.e3a.getActiveViews()[0];
    view.scene.traverseVisible = () => assert.fail("不应扫描模型");
    const group = {parent:view.scene, visible:true};
    const other = {...plane, parent:null};
    plane.parent = group;
    view.camera.layers = {};
    let matches = true;
    plane.layers = {test:() => matches};
    w.e3a.getCanvases = () => new Set([w.e3a.screenCanvas, plane, other]).values();
    assert.equal((await call("status")).e3a.worldCanvases, 1);
    group.visible = false;
    assert.equal((await call("status")).e3a.worldCanvases, 0);
    group.visible = true;
    matches = false;
    assert.equal((await call("status")).e3a.worldCanvases, 0);
});

// 运行扩展的实际 StagePort / TreeNode / Main。用小型替身取代游戏舞台和高亮蒙层。
function inspector() {
    const {w} = fixture();
    const stage = w.egret.lifecycle.stage, [anchor, image] = stage.children;
    function describe(o, type) { o.getDisplayName = () => type; }
    describe(stage, "egret.Stage");
    describe(anchor, "eui.Group");
    anchor.name = "";
    anchor.qaName = "Station__bg_back";
    describe(anchor.children[0], "eui.Button");
    const leaf = {hashCode:image.hashCode, name:"bg", qaName:"fallback", visible:true, alpha:1, stage, parent:stage};
    describe(leaf, "eui.Image");
    stage.children[1] = leaf;
    const obj = (id,type,name,children=[])=>{
        const o = {id,uuid:"uuid-" + id,type,name,children,visible:true,position:{x:1,y:2,z:3}};
        for (const child of children) child.parent = o;
        return o;
    };
    const mesh = obj(1,"Mesh","model");
    const sibling = obj(2,"Mesh","");
    const group = obj(3,"Group","models",[mesh,sibling]);
    const scene = obj(4,"Scene","station",[group]);
    const views = [{anchor,scene}, {anchor:leaf,scene}];
    w.e3a.getActiveViews = () => views;
    w.e3a.getCanvases = () => [];
    const out = [], timers = [];
    let receive, boot;
    w.egret.DisplayObject = w.egret.Sprite = function(){};
    w.addEventListener = (name,fn)=>{ if (name==="message") receive=fn; };
    w.postMessage = msg=>out.push({id:msg.id,data:JSON.parse(msg.data)});
    w.setTimeout = fn=>timers.push(fn);
    const ctx = vm.createContext(Object.assign(w,{window:w,console,location:{host:"game.test"},
        setInterval:fn=>{boot=fn;},clearInterval(){},performance:{now:()=>42}}));
    vm.runInContext(fs.readFileSync(path.join(path.dirname(process.argv[2]),"..","injectScripts.min.js"),"utf8"),ctx);
    boot();
    const dt = w.egret.devtool;
    const isp = Object.assign(new dt.EventBase(),{
        attach(){}, mask:{setTarget(){}}, preventTouch(){}, getLastSelected(){return null;},
        show(){ assert.fail("不能把三维模型交给二维选框"); }
    });
    dt.Egret2xInspector = function(){return isp;};
    dt.start();
    while (timers.length) timers.shift()();
    let id=0;
    function send(name,args={}){
        const key=String(++id);
        receive({data:{id:key,data:{name,...args}}});
        return out.find(m=>m.id===key)?.data;
    }
    const expand = node=>{
        const flat = send("expandTree",{hashCode:node.rawHash});
        assert(flat.__egretTreeFlat);
        return node._children;
    };
    const toggle = (node,value)=>send("applyChange",{hash:node.rawHash,expression:"['visible']",value});
    return {T:dt.TreeNode,stage,anchor,leaf,scene,group,mesh,sibling,views,isp,out,send,expand,toggle};
}

test("Group 和 Image 下按需展开真实 Three 层级，复用场景时 ID 独立，隐藏后能恢复", ()=>{
    const {T,anchor,leaf,scene,group,mesh,sibling,send,expand,toggle,out} = inspector();
    const [button,root]=T.getByHash(anchor.hashCode)._children;
    const copy=T.getByHash(leaf.hashCode)._children[0];
    assert.equal(T.getByHash(anchor.hashCode).threeAnchor,true);
    assert.equal(T.getByHash(anchor.hashCode).memberName,"Station__bg_back");
    assert.equal(T.getByHash(leaf.hashCode).memberName,"bg");
    assert.equal(anchor.name,"");
    assert.equal(button.name,"eui.Button");
    assert.equal(root.name,"THREE.Scene");
    assert.equal(root.memberName,"station");
    assert.equal(copy.name,"THREE.Scene");
    assert.equal(copy.parentHash,leaf.hashCode);
    assert(root.rawHash < -1 && copy.rawHash < -1 && copy.rawHash!==root.rawHash);
    assert.equal(root._children.length,0);
    assert.equal(root.hasChildren,true);
    assert.equal(toggle(root,false).success,true);
    assert.equal(scene.visible,false);
    const [g]=expand(root);
    assert.equal(g.name,"THREE.Group");
    assert.equal(g._children.length,0);
    const [m,b]=expand(g);
    assert.equal(m.raw.object3D,mesh);
    assert.equal(m.name,"THREE.Mesh");
    assert.equal(b.memberName,"#2");
    assert.equal(toggle(m,false).success,true);
    assert.equal(mesh.visible,false);
    assert.equal(sibling.visible,true);
    assert.equal(group.visible,true);
    assert.equal(toggle(root,true).success,true);
    assert.equal(scene.visible,true);
    assert.equal(mesh.visible,false);
    assert.equal(send("applyChange",{hash:m.rawHash,expressions:{"['visible']":true,"['alpha']":1}}).success,true);
    assert.equal(mesh.visible,true);
    assert(!Object.hasOwn(mesh,"alpha"));
    assert(!Object.hasOwn(mesh,"hashCode"));
    assert.equal(anchor.children.length,1);
    send("showTreeSelection",{data:m.rawHash});
    const props=out.at(-1).data.data.props.nodes.map(n=>n.data);
    assert(props.some(p=>p.name==="position" && p.value==='"1, 2, 3"'));
    assert(props.some(p=>p.name==="visible" && p.isSetter));
    assert(!props.some(p=>p.name==="object3D"));
    assert.equal(send("applyChange",{hash:m.rawHash,expression:".alpha",value:true}).success,false);
    send("refresh");
    expand(T.getByHash(anchor.hashCode));
    assert.equal(T.getByHash(root.rawHash).name,"THREE.Scene");
    assert.equal(T.getByHash(m.rawHash),undefined);
});

test("移除模型、替换视图后拒绝旧操作，未变化的 FPS 通知不重建树", ()=>{
    const {T,anchor,scene,mesh,views,isp,out,expand,toggle} = inspector();
    const root=T.getByHash(anchor.hashCode)._children[1];
    const [g]=expand(root);
    const [m]=expand(g);
    mesh.parent=null;
    assert.equal(toggle(m,false).success,false);
    assert.equal(mesh.visible,true);
    const count=()=>out.filter(m=>m.data.name==="updateTree").length;
    const baseline=count();
    for(let i=0;i<4;i++)isp.trigger("fps",60);
    assert.equal(count(),baseline);
    views.splice(0,views.length,{anchor,scene:{...scene,name:"new",children:[]}});
    assert.equal(toggle(root,false).success,false);
    assert.equal(scene.visible,true);
    isp.trigger("fps",60);
    assert.equal(count(),baseline+1);
    assert.equal(T.getByHash(g.rawHash),undefined);
    const next=T.getByHash(anchor.hashCode)._children[1];
    assert.equal(next.memberName,"new");
    assert.notEqual(next.rawHash,root.rawHash);
    views.length=0;
    isp.trigger("fps",60);
    assert.equal(T.getByHash(next.rawHash),undefined);
    assert.equal(T.getByHash(anchor.hashCode)._children.length,1);
});

test("折叠的锚点仍显示 [3D]，名称按文本显示，普通 Egret 项保留原标签", ()=>{
    const ctx = vm.createContext({window:{}, $(){}});
    vm.runInContext(fs.readFileSync(path.join(path.dirname(process.argv[2]),"..","ipt","panel","scripts","Loader.js"),"utf8"),ctx);
    const panel = ctx.egret.devtool.TreePanel.prototype;
    const {T,anchor,leaf} = inspector();
    assert.match(panel.buildLabel(T.getByHash(anchor.hashCode)),/\[3D\].*Station__bg_back.*eui.Group/);
    assert.match(panel.buildLabel(T.getByHash(leaf.hashCode)),/\[3D\].*bg.*eui.Image/);
    assert.equal(panel.buildLabel({name:"eui.Group"}),"eui.Group");
    assert.match(panel.buildLabel({name:"THREE.Mesh",memberName:"<a>"}),/&lt;a&gt;/);
});
