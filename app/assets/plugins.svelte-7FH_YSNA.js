const __vite__mapDeps=(i,m=__vite__mapDeps,d=(m.f||(m.f=["assets/PluginPermissionDialog-CJZmZ2Xq.js","assets/effects-KACuRwFt.js","assets/disclose-version-xihTtKlq.js","assets/client-DM4THYss.js","assets/lang-BlpqLRzZ.js","assets/rolldown-runtime-sJBDdmOt.js","assets/stores.svelte-DZVvSH0r.js","assets/index-client-CBVpqso_.js","assets/renderGuard-BRtnRp--.js","assets/preload-helper-Bk5ph38B.js","assets/ShDialog-DSoLYViH.js","assets/scroll-lock-B7p6Z0fW.js","assets/dialog-content-1YHKAvfY.js","assets/RenderBoundary-CmpQ65RD.js","assets/x-BRrbSaMQ.js","assets/Icon-DdQbHL6H.js","assets/ShButton-CCY1fJWD.js","assets/CheckInput-CrQOFzYa.js","assets/pluginPermissionCache-Cuw-cYid.js","assets/GuardedRoot-BZypwT5Q.js","assets/GuardedRoot-BaIQ9g-h.js","assets/esm-ChfxKITG.js"])))=>i.map(i=>d[i]);
import{a as e,t}from"./rolldown-runtime-sJBDdmOt.js";import{Et as n,st as r,tn as i}from"./effects-KACuRwFt.js";import"./index-client-CBVpqso_.js";import{n as a,t as o}from"./preload-helper-Bk5ph38B.js";import{K as s,W as c}from"./client-DM4THYss.js";import{C as l,E as u,T as d,_ as f,b as p,c as m,d as h,f as g,g as _,h as v,i as y,l as b,m as x,p as S,u as C,v as w,w as T,x as E,y as ee}from"./lang-BlpqLRzZ.js";import{D as te,F as D,G as O,I as ne,L as k,P as re,Q as ie,R as ae,Tt as A,Zt as oe,bt as se,l as j,z as ce}from"./stores.svelte-DZVvSH0r.js";import{$ as le,Er as ue,Jt as de,Kt as fe,N as pe,Tr as me,Yr as he,Yt as ge,ar as _e,dn as ve,et as ye,ir as be,o as xe,or as Se,pr as Ce,qt as we,r as Te,rr as Ee,w as De,wr as Oe,y as ke}from"./translator-DY3G7GA0.js";import{n as Ae,r as je}from"./pluginPermissionCache-Cuw-cYid.js";import{i as Me,l as Ne}from"./inlays-DiOrjlhi.js";import{O as Pe,j as Fe,t as Ie}from"./forageStorage-BDG18Xk-.js";import{C as Le,N as Re,f as ze,s as Be,v as Ve,w as He,x as Ue}from"./generationState-BJUs4F2h.js";import{C as We,S as M,i as Ge,k as Ke,w as qe}from"./generationPin-DahQX4BV.js";import{E as Je,_ as Ye,b as N,d as Xe,i as P,t as Ze}from"./databaseAccess.svelte-C_9s7Rev.js";import{E as Qe,a as $e,m as et,p as tt,s as F}from"./alert-B3g4_DfT.js";import{t as nt}from"./yieldTask-CABfMrxB.js";import{Q as I,R as rt,nt as it,rt as at,st as ot}from"./util-6FVI7j6y.js";import{t as st}from"./hasher-CSjSTTez.js";import{E as ct,Gt as lt,Lt as ut,Q as dt,Wt as ft,_ as pt,at as mt,g as ht,gt,it as L,lt as _t,nt as vt,tt as R,u as yt}from"./saveLoop.svelte-bjDoOuCA.js";import{A as bt,E as xt,g as St,k as Ct,s as wt}from"./database.svelte-CJrFGQPN.js";import{n as Tt}from"./assetManifestCache-lh3C9hLp.js";import{c as Et,l as Dt,s as Ot,u as kt}from"./types-UOP-ANk7.js";import{c as At,f as jt,o as Mt,u as Nt}from"./persistentKv-CtZQzTTg.js";import{i as Pt,r as Ft,t as It}from"./pluginStorageMeta-CkZywXb7.js";import{a as Lt,i as Rt,n as zt,r as Bt,t as Vt}from"./pluginSafeClass-BXP_T9JU.js";import{R as Ht}from"./reasoning-CVIAx6aP.js";import{a as Ut,c as Wt,d as Gt,g as z,h as Kt,i as qt,m as Jt,n as Yt,o as Xt,p as Zt,r as Qt,s as $t,t as en,u as tn,v as nn}from"./pluginStorageStore-BjuxTqKW.js";var B=new Map,rn=new Map,an=[],on=0,sn=4;async function cn(e){on<sn?on++:await new Promise(e=>an.push(e));try{return await e()}finally{let e=an.shift();e?e():on--}}var ln=/^v?(\d+(?:\.\d+)*)(?:-([\da-z-]+(?:\.[\da-z-]+)*))?(?:\+[\da-z-]+(?:\.[\da-z-]+)*)?$/i;function un(e,t){return e=e.replace(/^0+/,``),t=t.replace(/^0+/,``),e.length===t.length?e===t?0:e<t?-1:1:e.length<t.length?-1:1}function dn(e,t){let n=ln.exec(e),r=ln.exec(t),i=(e,t)=>t?t[1].split(`.`):e.split(`.`).map(e=>/^\d+$/.test(e)?e:`0`),a=i(e,n),o=i(t,r);for(let e=0;e<Math.max(a.length,o.length);e++){let t=un(a[e]??`0`,o[e]??`0`);if(t)return t}if(n?.[2]===r?.[2])return 0;if(!n?.[2]||!r?.[2])return n?.[2]?-1:1;let s=n[2].split(`.`),c=r[2].split(`.`);for(let e=0;e<Math.min(s.length,c.length);e++){if(s[e]===c[e])continue;let t=/^\d+$/.test(s[e]);if(t!==/^\d+$/.test(c[e]))return t?-1:1;if(!t)return s[e]<c[e]?-1:1;let n=un(s[e],c[e]);if(n)return n}return s.length===c.length?0:s.length<c.length?-1:1}async function fn(e,t){if(new URL(e).protocol!==`https:`)throw Error(`HTTPS required`);let n=new AbortController,r=setTimeout(()=>n.abort(),t?12e3:45e3);try{let r=await fetch(e,{headers:t?{Range:`bytes=0-511`}:{},signal:n.signal,cache:`no-cache`,credentials:`omit`});if(r.status!==200&&!(t&&r.status===206))throw Error(`HTTP `+r.status);if(r.url&&new URL(r.url).protocol!==`https:`)throw Error(`HTTPS required`);if(!t||!r.body)return(await r.text()).replace(/^\uFEFF/,``);let i=r.body.getReader(),a=new Uint8Array(512),o=0;try{for(;o<a.length;){let{value:e,done:t}=await i.read();if(t)break;let n=e.subarray(0,a.length-o);a.set(n,o),o+=n.length}}finally{i.cancel().catch(()=>{})}return new TextDecoder().decode(a.subarray(0,o))}finally{clearTimeout(r)}}function pn(e,t){let n=rn.get(e);if(n)return n;let r=B.get(e);if(!t&&r&&r.expires>Date.now())return Promise.resolve(r.version);let i=cn(async()=>{let t=(await fn(e,!0)).match(/^\/\/@version[ \t]+([^\s]+)/m)?.[1];if(!t||!ln.test(t))throw Error(`Invalid //@version`);return B.size>=256&&B.delete(B.keys().next().value),B.set(e,{version:t,expires:Date.now()+6e4}),t}).finally(()=>rn.delete(e));return rn.set(e,i),i}async function mn(e,t){if(!e.updateURL)return;if(e.versionOfPlugin&&!ln.test(e.versionOfPlugin))throw Error(`Invalid installed //@version`);let n=await pn(e.updateURL,t);if(dn(n,e.versionOfPlugin||`0`)>0)return{version:n,updateURL:e.updateURL}}function hn(e){return mn(e,!1).catch(()=>void 0)}function gn(e){return e instanceof Error?e.message:String(e)}async function _n(e,t){let n={updated:[],failed:[],skipped:[],current:0,cancelled:!1,deferred:!1,reloadFailed:[]},r=e.filter(e=>e.updateURL).map(({name:e,displayName:t,script:n,versionOfPlugin:r,updateURL:i})=>({name:e,displayName:t,script:n,versionOfPlugin:r,updateURL:i})),i=r.length,a=0;t.progress({phase:`checking`,done:a,total:i});let o=(await Promise.all(r.map(async e=>{try{let t=await mn(e,!0);if(t)return{target:e,version:t.version};n.current++}catch(t){n.failed.push({name:e.name,reason:gn(t)})}finally{t.progress({phase:`checking`,done:++a,total:i})}}))).filter(e=>!!e);if(!o.length)return n;if(t.progress({phase:`confirming`,done:0,total:o.length}),!await t.confirm(o))return n.cancelled=!0,n;let s=[];a=0;for(let e of o){let{target:r,version:i}=e;t.progress({phase:`installing`,done:++a,total:o.length});try{let a=await fn(r.updateURL,!1);if(!a.trim())throw Error(`Empty plugin`);let o=await t.prepare(e,a);if(!o){n.skipped.push(r.name);continue}if(o.name!==r.name||o.versionOfPlugin!==i)throw B.delete(r.updateURL),Error(`Plugin name or version changed after confirmation`);s.push([r,o])}catch(e){n.failed.push({name:r.name,reason:gn(e)})}}for(let[e,r]of s)try{t.commit(e,r)?n.updated.push(e.name):n.skipped.push(e.name)}catch(t){n.failed.push({name:e.name,reason:gn(t)})}return n.updated.length&&(t.progress({phase:`activating`,done:n.updated.length,total:n.updated.length}),await t.activate(n)),n}function vn(e,t){return Array.isArray(e)&&Array.isArray(t)?e.length===t.length&&e.every((e,n)=>e===t[n]):e===t}function yn(e,t,n){t.folderId=e.folderId,t.nodeOnlyFullStorageAccess=e.nodeOnlyFullStorageAccess,n&&(t.enabled=!!e.enabled);for(let n of Object.keys(t.arguments))vn(e.arguments?.[n],t.arguments[n])&&e.realArg&&n in e.realArg&&(t.realArg[n]=e.realArg[n])}function bn(e,t,n){let r=e.findIndex(e=>e.name===t.name),i=e[r];return!i||i.script!==t.script||i.updateURL!==t.updateURL||i.versionOfPlugin!==t.versionOfPlugin||n.name!==i.name||!n.versionOfPlugin||dn(n.versionOfPlugin,i.versionOfPlugin||`0`)<=0||e.some((e,t)=>t!==r&&e.name===i.name)?!1:(yn(i,n,!0),e[r]=n,!0)}a();var xn=[{nodeType:`CallExpression`,identifierName:`eval`,message:`Usage of "eval()" is forbidden.`,userAlertKey:`eval`},{nodeType:`NewExpression`,identifierName:`Function`,message:`Usage of "new Function()" is forbidden.`,userAlertKey:`eval`},{nodeType:`Identifier`,identifierName:`sessionStorage`,message:`Access to "sessionStorage" is forbidden.`,userAlertKey:`storageAccess`},{nodeType:`Identifier`,identifierName:`cookieStore`,message:`Access to "cookieStore" is forbidden.`,userAlertKey:`storageAccess`}],Sn=3,Cn=new Map,wn=`cache/plugin-safety/`;async function Tn(e){let t=[],n=`safety-${await st(new TextEncoder().encode(e))}`,r=Cn.get(n);if(r&&r.checkerVersion===Sn)return r;let i=await Mt(wn,n),a=await At(i);if(a&&a.checkerVersion===Sn)return Cn.set(n,a),a;try{let[n,r]=await Promise.all([o(()=>import(`./acorn-CFcZn6Wb.js`),[]),o(()=>import(`./walk-BY19e3GR.js`),[])]),i=n.parse(e,{ecmaVersion:`latest`});r.ancestor(i,{CallExpression(e){e.callee?.type===`Identifier`&&En(e,`CallExpression`,e.callee.name,t)},NewExpression(e){e.callee?.type===`Identifier`&&En(e,`NewExpression`,e.callee.name,t)},Identifier(e,n,r){let i=e.name;switch(i){case`window`:case`global`:case`globalThis`:case`self`:case`top`:case`parent`:case`frames`:e.name=`safeGlobalThis`;return;case`localStorage`:e.name=`safeLocalStorage`;return;case`indexedDB`:e.name=`safeIdbFactory`;return;case`document`:e.name=`safeDocument`;return;case`Function`:e.name=`SafeFunction`;return;case`prototype`:e.name=`safePrototype`;return;case`ownerDocument`:e.name=`safeOwnerDocument`;return;case`constructor`:e.name=`safeConstructor`;return}xn.some(e=>e.nodeType===`Identifier`&&e.identifierName===i)&&En(e,`Identifier`,i,t)}});let{generate:a}=await o(async()=>{let{generate:e}=await import(`./astring-BHel296B.js`);return{generate:e}},[]);e=a(i)}catch(t){return{isSafe:!1,errors:[{message:`Error during code verification: ${t.message}`,userAlertKey:`errorInVerification`}],checkerVersion:Sn,modifiedCode:e}}t.push({message:`Code passed safety checks but may still be unsafe due to limitations in static analysis.`,userAlertKey:`errorInVerification`});let s={isSafe:t.length===0,errors:t,checkerVersion:Sn,modifiedCode:e};return Cn.set(n,s),await jt(i,s),s}function En(e,t,n,r){let i=xn.find(e=>e.nodeType===t&&e.identifierName===n);i&&r.push({message:i.message,userAlertKey:i.userAlertKey})}var V=new Set,Dn=`RISUPOST_BACK`,On=`RISUPOST_CONTAINER_HIDDEN`,kn=2e3,An=new WeakMap,jn=0,Mn=!1;function Nn(e){let t=An.get(e);return t||(t={lastId:null,waiting:!1,timer:null,unhandled:!1,presses:[]},An.set(e,t)),t}function Pn(e){let t=An.get(e);t&&(t.timer&&clearTimeout(t.timer),t.timer=null,t.waiting=!1,t.unhandled=!1,t.lastId=null)}function Fn(e){return e.isConnected&&e.style.display!==`none`&&V.has(e)}function In(e){return Fn(e)}function Ln(e,t){V.add(e),t||ue({restoreFocus:!1}),t||Pn(e)}function Rn(){Mn||typeof window>`u`||(Mn=!0,window.addEventListener(`message`,e=>{let t=e.data;if(t&&t.type===`RISUPOST_BACK_RESULT`&&e.source)for(let n of V){if(n.contentWindow!==e.source)continue;let r=An.get(n);if(!r||r.lastId===null||r.lastId!==t.id)return;r.timer&&clearTimeout(r.timer),r.timer=null,r.waiting=!1,r.unhandled=t.handled!==!0;return}}))}function zn(){let e=null;for(let t of V)Fn(t)&&(!e||e.compareDocumentPosition(t)&Node.DOCUMENT_POSITION_FOLLOWING)&&(e=t);return e}function Bn(e){e.style.display=`none`,V.delete(e),Pn(e)}var Vn=new WeakMap;function Hn(e,t){Vn.set(e,t)}function Un(e){Bn(e);try{e.contentWindow?.postMessage({type:On},`*`)}catch{}try{Vn.get(e)?.()}catch(e){console.warn(`[RisuPost] plugin recovery after back failed`,e)}}var Wn=null;function Gn(e){Wn=e}function Kn(e=Date.now()){if(Wn){let e=Wn;return Wn=null,e(),!0}let t=zn();if(!t)return!1;Rn();let n=Nn(t);if(n.presses=n.presses.filter(t=>e-t<kn),n.presses.push(e),n.presses.length>=3||n.unhandled&&!n.waiting)return Un(t),!0;if(n.waiting)return!0;let r=`back-${++jn}`;n.lastId=r,n.waiting=!0,n.unhandled=!1,n.timer=setTimeout(()=>{n.lastId===r&&n.waiting&&(n.waiting=!1,n.timer=null,n.unhandled=!0)},600);try{t.contentWindow?.postMessage({type:Dn,id:r},`*`)}catch{}return!0}function qn(e,t){let n=!1;try{let r=new e.CustomEvent(`risupostback`,{cancelable:!0});if(e.dispatchEvent(r),n=r.defaultPrevented,!n){let n=t.activeElement||t.body||t.documentElement,r={key:`Escape`,code:`Escape`,keyCode:27,which:27,bubbles:!0,cancelable:!0,composed:!0};n.dispatchEvent(new e.KeyboardEvent(`keydown`,r)),n.dispatchEvent(new e.KeyboardEvent(`keyup`,r))}}catch(e){console.warn(`[RisuPost] back key for plugin failed`,e)}return n}var Jn=new Map,Yn=n({snapshot:[],updatedAt:0}),Xn=null;function Zn(){Xn||=setTimeout(()=>{Xn=null,Qn()},250)}function Qn(){Yn.snapshot=[...Jn.values()].map(e=>({...e})).sort((e,t)=>t.errors-e.errors||t.maxExecMs-e.maxExecMs||e.name.localeCompare(t.name)),Yn.updatedAt=Date.now()}function $n(e,t=`3.0`,n=0){let r=Jn.get(e);return r?(t&&(r.apiVersion=t),n>0&&(r.scriptBytes=n)):(r={name:e,apiVersion:t,status:`stopped`,scriptBytes:n,loadMs:0,apiCalls:0,callbackCalls:0,totalExecMs:0,maxExecMs:0,errors:0,lastError:null,lastErrorAt:null,loadedAt:null},Jn.set(e,r)),r}function er(e,t,n){let r=$n(e,t,n);return r.status=`running`,r.loadedAt=Date.now(),typeof performance<`u`?performance.now():Date.now()}function H(e,t,n){let r=$n(e),i=typeof performance<`u`?performance.now():Date.now();r.loadMs=Math.max(0,Math.round((i-t)*10)/10),n?(r.status=`error`,r.errors+=1,r.lastError=n instanceof Error?n.message:String(n),r.lastErrorAt=Date.now()):r.status=`running`,Zn()}function tr(e,t,n,r){if(!e)return;let i=$n(e),a=Math.max(0,Number.isFinite(n)?n:0);t===`api`?i.apiCalls+=1:i.callbackCalls+=1,i.totalExecMs+=a,a>i.maxExecMs&&(i.maxExecMs=Math.round(a*10)/10),r&&(i.errors+=1,i.lastError=r instanceof Error?r.message:String(r),i.lastErrorAt=Date.now()),Zn()}function nr(e){let t=Jn.get(e);t&&(t.status=`stopped`,Zn())}function rr(){Jn.clear(),Qn()}function ir(e,t){return e.status===`error`||e.errors>0?`error`:e.loadMs>=1e3||e.maxExecMs>=500?`slow`:(t?.listeners??0)>50||(t?.liveInstances??0)>500?`warning`:`healthy`}var ar=`
await (async function() {
    const pendingRequests = new Map();
    const callbackRegistry = new Map();
    const callbackIdByFunction = new WeakMap();
    const proxyRefRegistry = new WeakMap();
    const releaseBuffer = [];
    const flushReleases = () => {
        if (releaseBuffer.length === 0) return;
        const ids = releaseBuffer.splice(0);
        try {
            send({ type: 'RELEASE_INSTANCE', ids: ids });
        } catch (_) {
            // Frame is tearing down; host clears its registry anyway
        }
    };
    const releaseRegistry = new FinalizationRegistry((id) => {
        // Schedule one flush per burst: first push arms the microtask.
        if (releaseBuffer.length === 0) queueMicrotask(flushReleases);
        releaseBuffer.push(id);
    });
    const abortControllers = new Map();

    function serializeArg(arg) {
        if (typeof arg === 'function') {
            const existingId = callbackIdByFunction.get(arg);
            if (existingId) {
                return { __type: 'CALLBACK_REF', id: existingId };
            }
            const id = 'cb_' + Math.random().toString(36).substring(2);
            callbackRegistry.set(id, arg);
            callbackIdByFunction.set(arg, id);
            return { __type: 'CALLBACK_REF', id: id };
        }
        if (arg && typeof arg === 'object') {
            const refId = proxyRefRegistry.get(arg);
            if (refId) {
                return { __type: 'REMOTE_REF', id: refId };
            }
            if (arg.constructor === Object) {
                let out = null;
                for (const [key, val] of Object.entries(arg)) {
                    if (val instanceof AbortSignal) {
                        if (!out) out = { ...arg };
                        const abortId = 'abort_' + Math.random().toString(36).substring(2);

                        if (!val.aborted) {
                            val.addEventListener('abort', () => {
                                send({ type: 'ABORT_SIGNAL', abortId });
                            }, { once: true });
                        }

                        out[key] = { __type: 'ABORT_SIGNAL_REF', abortId, aborted: val.aborted };
                    }
                }
                if (out) return out;
            }
        }
        return arg;
    }

    function deserializeResult(val) {
        if (val && typeof val === 'object' && val.__type === 'REMOTE_REF') {
            const proxy = new Proxy({}, {
                get: (target, prop) => {
                    if (prop === 'then') return undefined;
                    if (prop === 'release') {
                        return () => send({ type: 'RELEASE_INSTANCE', id: val.id });
                    }
                    return (...args) => {
                        // Extracted methods must pin their owning proxy:
                        // without this reference the proxy could be
                        // collected (and auto-released) while this
                        // function is still callable.
                        void proxy;
                        return sendRequest('CALL_INSTANCE', {
                            id: val.id,
                            method: prop,
                            args: args
                        });
                    };
                }
            });
            // Store the mapping so we can serialize it back
            proxyRefRegistry.set(proxy, val.id);
            // Held value must be the id string, never the proxy itself:
            // the registry holds it strongly until cleanup fires.
            releaseRegistry.register(proxy, val.id);
            return proxy;
        }
        if (val && typeof val === 'object' && val.__type === 'CALLBACK_STREAMS') {
            //specialType, one of
            // - Response
            // - none
            const specialType = val.__specialType;
            if (specialType === 'Response') {
                return new Response(val.value, val.init);
            }
            return val.value;
        }
        return val;
    }

    function collectTransferables(obj, transferables = []) {
        if (!obj || typeof obj !== 'object') return transferables;

        if (obj instanceof ArrayBuffer ||
            obj instanceof MessagePort ||
            obj instanceof ImageBitmap ||
            (typeof OffscreenCanvas !== 'undefined' && obj instanceof OffscreenCanvas)) {
            transferables.push(obj);
        }
        else if (ArrayBuffer.isView(obj) && obj.buffer instanceof ArrayBuffer) {
            transferables.push(obj.buffer);
        }
        else if (Array.isArray(obj)) {
            obj.forEach(item => collectTransferables(item, transferables));
        }
        else if (obj.constructor === Object) {
            Object.values(obj).forEach(value => collectTransferables(value, transferables));
        }

        return transferables;
    }

    function replaceStreamsWithPorts(obj, onAllStreamsFinished) {
        const ports = [];
        const cleanups = [];
        let activeStreams = 0;
        if (!obj || typeof obj !== 'object') return { result: obj, ports, cleanups };

        function replace(val) {
            if (!(val instanceof ReadableStream)) return val;

            const ch = new MessageChannel();
            ports.push(ch.port2);
            activeStreams++;

            const reader = val.getReader();
            let credits = 0;
            let reading = false;
            let finished = false;

            function finish() {
                if (finished) return;
                finished = true;
                ch.port1.onmessage = null;
                ch.port1.close();
                activeStreams--;
                if (activeStreams === 0 && onAllStreamsFinished) {
                    onAllStreamsFinished();
                }
            }

            cleanups.push(() => {
                reader.cancel().catch(() => {});
                finish();
            });

            async function pump() {
                if (reading || finished) return;
                reading = true;
                try {
                    while (credits > 0 && !finished) {
                        credits--;
                        const { done, value } = await reader.read();
                        if (finished) return;
                        if (done) { ch.port1.postMessage({ done: true }); finish(); return; }
                        ch.port1.postMessage({ done: false, value });
                    }
                } catch (e) {
                    try { ch.port1.postMessage({ done: true, error: e.message }); } catch(_) {}
                    finish();
                } finally {
                    reading = false;
                }
            }

            ch.port1.onmessage = (e) => {
                if (e.data?.cancel) {
                    reader.cancel();
                    finish();
                } else if (e.data?.pull) {
                    credits++;
                    pump();
                }
            };

            return { __type: 'STREAM_PORT', portIndex: ports.length - 1 };
        }

        if (obj instanceof ReadableStream) return { result: replace(obj), ports, cleanups };
        if (obj.constructor === Object) {
            const out = {};
            for (const k of Object.keys(obj)) out[k] = replace(obj[k]);
            return { result: out, ports, cleanups };
        }

        return { result: obj, ports, cleanups };
    }

    function reconstructStreamsFromPorts(obj, ports) {
        if (!obj || typeof obj !== 'object') return obj;

        function reconstruct(val) {
            if (!val || val.__type !== 'STREAM_PORT' || typeof val.portIndex !== 'number') return val;

            const port = ports[val.portIndex];
            if (!port) throw new Error('Stream port at index ' + val.portIndex + ' not received');

            return new ReadableStream({
                start(controller) {
                    port.onmessage = (e) => {
                        if (e.data.done) {
                            if (e.data.error) controller.error(new Error(e.data.error));
                            else controller.close();
                            port.onmessage = null;
                            port.close();
                        } else {
                            controller.enqueue(e.data.value);
                        }
                    };
                },
                pull() {
                    port.postMessage({ pull: true });
                },
                cancel() {
                    port.postMessage({ cancel: true });
                    port.onmessage = null;
                    port.close();
                }
            });
        }

        if (obj.__type === 'STREAM_PORT') return reconstruct(obj);
        if (obj.constructor === Object) {
            const out = {};
            for (const k of Object.keys(obj)) out[k] = reconstruct(obj[k]);
            return out;
        }

        return obj;
    }

    function send(payload, transferables = []) {
        window.parent.postMessage(payload, '*', transferables);
    }

    function sendRequest(type, payload) {
        return new Promise((resolve, reject) => {
            const reqId = Math.random().toString(36).substring(7);
            pendingRequests.set(reqId, { resolve, reject });


            if (payload.args) {
                payload.args = payload.args.map(serializeArg);
            }

            const message = { type: type, reqId: reqId, ...payload };
            const transferables = collectTransferables(message);
            send(message, transferables);
        });
    }

    
    
    
    window.addEventListener('message', async (event) => {
        if (event.source !== window.parent) return;

        const data = event.data;
        if (!data) return;


        if (data.type === 'RESPONSE' && data.reqId) {
            const req = pendingRequests.get(data.reqId);
            if (req) {
                if (data.error) req.reject(new Error(data.error));
                else {
                    try {
                        req.resolve(deserializeResult(reconstructStreamsFromPorts(data.result, event.ports)));
                    } catch (e) {
                        req.reject(e);
                    }
                }
                pendingRequests.delete(data.reqId);
            }
        }

        else if (data.type === 'EXECUTE_CODE' && data.reqId) {
            const response = { type: 'EXEC_RESULT', reqId: data.reqId };
            try {
                const result = await eval('(async () => {' + data.code + '})()');
                response.result = result;
            } catch (e) {
                response.error = e.message || String(e);
            }
            send(response);
        }

        else if (data.type === 'RISUPOST_BACK') {
            // The Android back key while this plugin's fullscreen container
            // covers the app (pluginOverlays.ts). A plugin can take it itself
            // (window 'risupostback', preventDefault()); otherwise it gets the
            // Escape key, which plugins already use to close or skip, and the
            // app hides the container at the next press if it is still shown.
            const handled = (${qn.toString()})(window, document);
            try { send({ type: 'RISUPOST_BACK_RESULT', id: data.id, handled: handled }); } catch (_) {}
        }

        else if (data.type === 'RISUPOST_CONTAINER_HIDDEN') {
            // The app hid this plugin's fullscreen container itself (back
            // pressed again while it stayed). A plugin may listen to reset.
            try { window.dispatchEvent(new CustomEvent('risupostcontainerhidden')); } catch (_) {}
        }

        else if (data.type === 'ABORT_SIGNAL' && data.abortId) {
            const controller = abortControllers.get(data.abortId);
            if (controller) {
                controller.abort();
                abortControllers.delete(data.abortId);
            }
        }

        else if (data.type === 'INVOKE_CALLBACK' && data.id) {
            const fn = callbackRegistry.get(data.id);
            const response = { type: 'CALLBACK_RETURN', reqId: data.reqId };
            const usedAbortIds = [];
            let transferables = [];
            let streamCleanups = [];

            const releaseAbortControllers = () => {
                for (const id of usedAbortIds) {
                    abortControllers.delete(id);
                }
            };

            const rollbackStreams = () => {
                for (const cleanup of streamCleanups) {
                    try { cleanup(); } catch(_) {}
                }
                streamCleanups = [];
            };

            try {
                if (!fn) throw new Error("Callback not found or released");
                const deserializedArgs = (data.args || []).map(function(a) {
                    if (a && typeof a === 'object' && a.__type === 'ABORT_SIGNAL_REF') {
                        const controller = new AbortController();
                        abortControllers.set(a.abortId, controller);
                        usedAbortIds.push(a.abortId);
                        if (a.aborted) { controller.abort(); }
                        return controller.signal;
                    }
                    return deserializeResult(a);
                });
                const result = await fn(...deserializedArgs);
                response.result = result;
                const { result: streamResult, ports: streamPorts, cleanups } = replaceStreamsWithPorts(response.result, releaseAbortControllers);
                response.result = streamResult;
                streamCleanups = cleanups;
                transferables = collectTransferables(response, streamPorts);
            } catch (e) {
                rollbackStreams();
                delete response.result;
                response.error = (e && e.message) || String(e || "Guest callback error");
            }
            // Keep abort controllers alive while bridged streams remain open
            if (streamCleanups.length === 0) {
                releaseAbortControllers();
            }
            try {
                send(response, transferables);
            } catch (e) {
                rollbackStreams();
                releaseAbortControllers();
                try {
                    send({
                        type: 'CALLBACK_RETURN',
                        reqId: data.reqId,
                        error: 'Failed to post message to parent: ' + ((e && e.message) || String(e || "Unknown error"))
                    });
                } catch(_) {}
            }
        }
    });





    const propertyCache = new Map();

    window.risuai = new Proxy({}, {
        get: (target, prop) => {
            if (propertyCache.has(prop)) {
                return propertyCache.get(prop);
            }
            return (...args) => sendRequest('CALL_ROOT', { method: prop, args: args });
        }
    });
    window.Risuai = window.risuai;

    try {
        // Initialize cached properties
        const propsToInit = await window.risuai._getPropertiesForInitialization();
        console.log('Initializing risuai properties:', JSON.stringify(propsToInit.list));
        for (let i = 0; i < propsToInit.list.length; i++) {
            const key = propsToInit.list[i];
            const value = propsToInit[key];
            propertyCache.set(key, value);
        }

        // Initialize aliases
        const aliases = await window.risuai._getAliases();
        const aliasKeys = Object.keys(aliases);
        for (let i = 0; i < aliasKeys.length; i++) {
            const aliasKey = aliasKeys[i];
            const childrens = Object.keys(aliases[aliasKey]);
            const aliasObj = {};
            for (let j = 0; j < childrens.length; j++) {
                const childKey = childrens[j];
                aliasObj[childKey] = risuai[aliases[aliasKey][childKey]];
            }
            propertyCache.set(aliasKey, aliasObj);
        }

        // Initialize helper functions defined in the guest

        propertyCache.set('unwarpSafeArray', async (safeArray) => {
            const length = await safeArray.length();
            const result = [];
            for (let i = 0; i < length; i++) {
                const item = await safeArray.at(i);
                result.push(item);
            }
            return result;
        });
    } catch (e) {
        console.error('Failed to initialize risuai properties:', e);
    }

    window.initOldApiGlobal = () => {
        const keys = risuai._getOldKeys()
        for(const key of keys){
            window[key] = risuai[key];
        }
    }

    // Bridge plugin file exports through the host window's downloadFile().
    // Sandboxed srcdoc iframes have an opaque "null" origin, so native
    // <a download href="blob:null/..."> fails on Android/iOS WebViews (and
    // races with immediate URL.revokeObjectURL on desktop), and native
    // showSaveFilePicker() throws SecurityError in opaque frames.
    try {
        const origCreateObjectURL = URL.createObjectURL.bind(URL);
        const origRevokeObjectURL = URL.revokeObjectURL.bind(URL);
        const trackedBlobUrls = new Map();

        URL.createObjectURL = function(obj) {
            const url = origCreateObjectURL(obj);
            if (obj instanceof Blob) {
                if (trackedBlobUrls.size >= 128) {
                    const oldestKey = trackedBlobUrls.keys().next().value;
                    const oldest = trackedBlobUrls.get(oldestKey);
                    if (oldest && oldest.timer) clearTimeout(oldest.timer);
                    trackedBlobUrls.delete(oldestKey);
                    try { origRevokeObjectURL(oldestKey); } catch (_) {}
                }
                trackedBlobUrls.set(url, { blob: obj, timer: null });
            }
            return url;
        };

        URL.revokeObjectURL = function(url) {
            const entry = trackedBlobUrls.get(url);
            if (entry) {
                if (entry.timer) clearTimeout(entry.timer);
                entry.timer = setTimeout(() => {
                    trackedBlobUrls.delete(url);
                    try { origRevokeObjectURL(url); } catch (_) {}
                }, 15000);
                return;
            }
            return origRevokeObjectURL(url);
        };

        function decodeDataUrl(href) {
            try {
                const comma = href.indexOf(',');
                if (comma < 0) return null;
                const header = href.slice(5, comma);
                const payload = href.slice(comma + 1);
                const isBase64 = /;base64$/i.test(header);
                const mimeType = header.replace(/;base64$/i, '').trim() || 'application/octet-stream';
                if (isBase64) {
                    const binary = atob(payload.replace(/\s+/g, ''));
                    const bytes = new Uint8Array(binary.length);
                    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
                    return { bytes, mimeType };
                }
                const decoded = decodeURIComponent(payload);
                return { bytes: new TextEncoder().encode(decoded), mimeType };
            } catch (_) {
                return null;
            }
        }

        function triggerHostBlobDownload(filename, blobOrBytes, mimeType) {
            const name = (typeof filename === 'string' && filename.trim()) ? filename.trim() : 'download';
            const work = (async () => {
                let buf;
                let mime = mimeType || 'application/octet-stream';
                if (blobOrBytes instanceof Blob) {
                    mime = blobOrBytes.type || mime;
                    buf = await blobOrBytes.arrayBuffer();
                } else if (blobOrBytes instanceof Uint8Array) {
                    buf = blobOrBytes.buffer.slice(blobOrBytes.byteOffset, blobOrBytes.byteOffset + blobOrBytes.byteLength);
                } else if (blobOrBytes instanceof ArrayBuffer) {
                    buf = blobOrBytes.slice(0);
                } else {
                    buf = new TextEncoder().encode(String(blobOrBytes ?? '')).buffer;
                }
                await sendRequest('DOWNLOAD_FILE', { filename: name, mimeType: mime, data: buf });
            })();
            work.catch((err) => {
                console.error('[Plugin Download Bridge] Failed to download file:', name, err);
            });
            return work;
        }

        function interceptAnchorDownload(anchor) {
            if (!anchor || typeof anchor.getAttribute !== 'function') return false;
            const hasDownload = anchor.hasAttribute('download') || (typeof anchor.download === 'string' && anchor.download.length > 0);
            if (!hasDownload) return false;
            const href = anchor.getAttribute('href') || anchor.href || '';
            if (!href) return false;
            const filename = anchor.getAttribute('download') || anchor.download || 'download';
            if (href.startsWith('blob:')) {
                const entry = trackedBlobUrls.get(href);
                if (!entry) return false;
                triggerHostBlobDownload(filename, entry.blob, entry.blob.type);
                return true;
            }
            if (href.startsWith('data:')) {
                const parsed = decodeDataUrl(href);
                if (!parsed) return false;
                triggerHostBlobDownload(filename, parsed.bytes, parsed.mimeType);
                return true;
            }
            return false;
        }

        if (typeof HTMLAnchorElement !== 'undefined' && HTMLAnchorElement.prototype && HTMLAnchorElement.prototype.click) {
            const origAnchorClick = HTMLAnchorElement.prototype.click;
            HTMLAnchorElement.prototype.click = function() {
                if (interceptAnchorDownload(this)) return;
                return origAnchorClick.call(this);
            };
        }

        document.addEventListener('click', (event) => {
            const target = event.target;
            const anchor = target && typeof target.closest === 'function' ? target.closest('a[download]') : null;
            if (anchor && interceptAnchorDownload(anchor)) {
                event.preventDefault();
                event.stopImmediatePropagation();
            }
        }, true);

        window.showSaveFilePicker = async function(options) {
            const suggested = (options && typeof options.suggestedName === 'string' && options.suggestedName.trim())
                ? options.suggestedName.trim()
                : 'download';
            const types = options && Array.isArray(options.types) ? options.types : [];
            let mimeType = 'application/octet-stream';
            if (types[0] && types[0].accept && typeof types[0].accept === 'object') {
                const firstMime = Object.keys(types[0].accept)[0];
                if (firstMime) mimeType = firstMime;
            }
            return {
                kind: 'file',
                name: suggested,
                async createWritable() {
                    const chunks = [];
                    let closed = false;
                    return {
                        async write(chunk) {
                            if (closed) throw new TypeError('Writable stream is closed');
                            if (chunk && typeof chunk === 'object' && 'type' in chunk) {
                                if (chunk.type === 'write' && 'data' in chunk) chunks.push(chunk.data);
                                return;
                            }
                            chunks.push(chunk);
                        },
                        async close() {
                            if (closed) return;
                            closed = true;
                            const blob = new Blob(chunks, { type: mimeType });
                            const buf = await blob.arrayBuffer();
                            await sendRequest('DOWNLOAD_FILE', {
                                filename: suggested,
                                mimeType: blob.type || mimeType,
                                data: buf
                            });
                        },
                        async abort() {
                            closed = true;
                            chunks.length = 0;
                        }
                    };
                }
            };
        };
    } catch (e) {
        console.warn('[Plugin Download Bridge] Setup skipped:', e);
    }

    Object.freeze(window.postMessage);
})();
`;function or(e){return`
            document.querySelector('meta#csp-meta')?.remove();
            (async () => {
                ${ar}

                (async () => {
                    ${e}
                })()
            })();
        `}function sr(e){return JSON.stringify(e).replace(/</g,`\\u003c`).replace(/\u2028/g,`\\u2028`).replace(/\u2029/g,`\\u2029`)}function cr(e,t,n){let r=sr(or(n)),i=typeof document<`u`&&document.documentElement?.style?.colorScheme===`light`?`light`:`dark`;return`
      <!DOCTYPE html>
      <html>
      <head>
        <meta charset="UTF-8">
        <meta name="color-scheme" content="${i}">
        <meta http-equiv="Content-Security-Policy" content="${e}" id="csp-meta">
      </head>
      <body>
        <style>
            :root {
                color-scheme: ${i};
            }
            body {
                background-color: transparent;
            }
        </style>
        <script nonce="${t}">
            (() => {
                const loader = document.currentScript;
                const guest = document.createElement('script');
                guest.setAttribute('nonce', ${JSON.stringify(t)});
                guest.nonce = ${JSON.stringify(t)};
                guest.textContent = ${r};
                loader.replaceWith(guest);
            })();
        <\/script>
      </body>
      </html>
    `}function lr(){let e=Promise.reject(new me);return e.catch(()=>{}),e}var ur=class{iframe;apiFactory;pluginName;nonce=N();csp=`connect-src 'none'; script-src 'nonce-${this.nonce}' 'wasm-unsafe-eval'; frame-src 'none'; object-src 'none'; style-src * 'unsafe-inline'; default-src 'none'; img-src * data: blob:; font-src * data: blob:; media-src * data: blob:; base-uri 'none';`;instanceRegistry=new Map;refIdCounter=0;abortControllers=new Map;messageHandlerRef=null;callbackWrapperCache=new Map;pendingCallbacks=new Map;terminated=!1;activeStreamCleanups=new Set;callsInFlight=0;constructor(e,t){this.apiFactory=e,this.pluginName=t}getRuntimeStats(){return{liveInstances:this.instanceRegistry.size,pendingCallbacks:this.pendingCallbacks.size,callsInFlight:this.callsInFlight,activeStreams:this.activeStreamCleanups.size}}busy(){return this.callsInFlight>0||this.pendingCallbacks.size>0||this.activeStreamCleanups.size>0}executeInIframe(e){return new Promise((t,n)=>{let r=`exec_`+Math.random().toString(36).substring(2),i=e=>{if(e.source!==this.iframe.contentWindow)return;let a=e.data;a.type===`EXEC_RESULT`&&a.reqId===r&&(window.removeEventListener(`message`,i),a.error?n(Error(a.error)):t(a.result))};window.addEventListener(`message`,i),this.iframe.contentWindow?.postMessage({type:`EXECUTE_CODE`,reqId:r,code:e},`*`)})}collectTransferables(e,t=[]){return!e||typeof e!=`object`||(e instanceof ArrayBuffer||e instanceof MessagePort||e instanceof ImageBitmap||e instanceof WritableStream||e instanceof TransformStream||typeof OffscreenCanvas<`u`&&e instanceof OffscreenCanvas?t.push(e):ArrayBuffer.isView(e)&&e.buffer instanceof ArrayBuffer?t.push(e.buffer):Array.isArray(e)?e.forEach(e=>this.collectTransferables(e,t)):e.constructor===Object&&Object.values(e).forEach(e=>this.collectTransferables(e,t))),t}serialize(e){if(e&&(typeof e==`object`||typeof e==`function`)&&e.__classType===`REMOTE_REQUIRED`){if(e===null)return null;if(Array.isArray(e))return e;let t=`ref_`+ ++this.refIdCounter;return this.instanceRegistry.set(t,e),{__type:`REMOTE_REF`,id:t}}return e instanceof Response?{__type:`CALLBACK_STREAMS`,__specialType:`Response`,value:e.body,init:{status:e.status,statusText:e.statusText,headers:Array.from(e.headers.entries())}}:e instanceof WritableStream||e instanceof TransformStream?{__type:`CALLBACK_STREAMS`,__specialType:`none`,value:e}:e}deserializeArgs(e,t){return e.map(e=>{if(e&&e.__type===`CALLBACK_REF`){let t=e,n=this.callbackWrapperCache.get(t.id);if(n)return n;let r=(...e)=>{if(this.terminated)return lr();let n=`cb_req_`+Math.random().toString(36).substring(2),r=new Promise((r,i)=>{this.pendingCallbacks.set(n,{resolve:r,reject:i,startedAt:typeof performance<`u`?performance.now():Date.now()});let a=e.map(e=>{if(e instanceof AbortSignal){let t=`abort_`+Math.random().toString(36).substring(2),n={__type:`ABORT_SIGNAL_REF`,abortId:t,aborted:e.aborted};return e.aborted||e.addEventListener(`abort`,()=>{try{this.iframe.contentWindow?.postMessage({type:`ABORT_SIGNAL`,abortId:t},`*`)}catch{}},{once:!0}),n}return this.serialize(e)}),o={type:`INVOKE_CALLBACK`,id:t.id,reqId:n,args:a},s=this.collectTransferables(o);this.iframe.contentWindow?.postMessage(o,`*`,s)}),i=this.pendingCallbacks.get(n);return i&&(i.call=r),r};return this.callbackWrapperCache.set(t.id,r),r}if(e&&e.__type===`REMOTE_REF`){let t=e,n=this.instanceRegistry.get(t.id);if(n)return n;throw Error(`Instance not found or released`)}if(e&&typeof e==`object`&&e.constructor===Object){let n=null;for(let[r,i]of Object.entries(e))if(i&&i.__type===`ABORT_SIGNAL_REF`){n||={...e};let a=i,o=new AbortController;a.aborted?o.abort():this.abortControllers.set(a.abortId,o),t?.push(a.abortId),n[r]=o.signal}if(n)return n}return e})}replaceStreamsWithPorts(e,t){let n=[],r=[],i=0;if(!e||typeof e!=`object`)return{result:e,ports:n,cleanups:r};let a=e=>{if(!(e instanceof ReadableStream))return e;let a=new MessageChannel;n.push(a.port2),i++;let o=e.getReader(),s=0,c=!1,l=!1,u=()=>{l||(l=!0,a.port1.onmessage=null,a.port1.close(),this.activeStreamCleanups.delete(d),i--,i===0&&t?.())},d=()=>{o.cancel().catch(()=>{}),u()};this.activeStreamCleanups.add(d),r.push(d);let f=async()=>{if(!(c||l)){c=!0;try{for(;s>0&&!l;){s--;let{done:e,value:t}=await o.read();if(l)return;if(e){a.port1.postMessage({done:!0}),u();return}a.port1.postMessage({done:!1,value:t})}}catch(e){try{a.port1.postMessage({done:!0,error:e.message})}catch{}u()}finally{c=!1}}};return a.port1.onmessage=e=>{e.data?.cancel?(o.cancel(),u()):e.data?.pull&&(s++,f())},{__type:`STREAM_PORT`,portIndex:n.length-1}};if(e instanceof ReadableStream)return{result:a(e),ports:n,cleanups:r};if(e.constructor===Object){let t={};for(let n of Object.keys(e))t[n]=a(e[n]);return{result:t,ports:n,cleanups:r}}return{result:e,ports:n,cleanups:r}}reconstructStreamsFromPorts(e,t){if(!e||typeof e!=`object`)return e;let n=e=>{if(e?.__type!==`STREAM_PORT`||typeof e.portIndex!=`number`)return e;let n=t[e.portIndex];if(!n)throw Error(`Stream port at index ${e.portIndex} not received`);let r=this.activeStreamCleanups,i=null,a=()=>{i&&=(r.delete(i),null)};return new ReadableStream({start(e){n.onmessage=t=>{t.data.done?(t.data.error?e.error(Error(t.data.error)):e.close(),n.onmessage=null,n.close(),a()):e.enqueue(t.data.value)},i=()=>{e.error(new me),n.onmessage=null,n.close()},r.add(i)},pull(){n.postMessage({pull:!0})},cancel(){n.postMessage({cancel:!0}),n.onmessage=null,n.close(),a()}})};if(e.__type===`STREAM_PORT`)return n(e);if(e.constructor===Object){let t={};for(let r of Object.keys(e))t[r]=n(e[r]);return t}return e}closeActiveStreams(){for(let e of[...this.activeStreamCleanups])try{e()}catch{}this.activeStreamCleanups.clear()}run(e,t){e instanceof HTMLIFrameElement?this.iframe=e:(this.iframe=document.createElement(`iframe`),e.appendChild(this.iframe)),this.iframe.style.width=`100%`,this.iframe.style.height=`100%`,this.iframe.style.border=`none`,this.iframe.style.backgroundColor=`transparent`,this.iframe.setAttribute(`allowTransparency`,`true`),this.iframe.sandbox.add(`allow-scripts`),this.iframe.sandbox.add(`allow-modals`),this.iframe.sandbox.add(`allow-downloads`),this.iframe.sandbox.add(`allow-popups`),this.iframe.sandbox.add(`allow-popups-to-escape-sandbox`),this.iframe.setAttribute(`allow`,`screen-wake-lock`),this.iframe.setAttribute(`csp`,this.csp);let n=async e=>{if(e.source!==this.iframe.contentWindow)return;let t=e.data;if(t.type===`CALLBACK_RETURN`){let n=this.pendingCallbacks.get(t.reqId);if(n){let r=(typeof performance<`u`?performance.now():Date.now())-n.startedAt,i=t.error;if(t.error)n.reject(Error(t.error));else try{n.resolve(this.reconstructStreamsFromPorts(t.result,e.ports))}catch(e){i=e,n.reject(e)}tr(this.pluginName,`callback`,r,i),this.pendingCallbacks.delete(t.reqId)}}else if(t.type===`ABORT_SIGNAL`){let e=this.abortControllers.get(t.abortId);e&&(e.abort(),this.abortControllers.delete(t.abortId))}else if(t.type===`RELEASE_INSTANCE`){if(t.id&&this.instanceRegistry.delete(t.id),Array.isArray(t.ids))for(let e of t.ids)this.instanceRegistry.delete(e)}else if(t.type===`DOWNLOAD_FILE`){let e={type:`RESPONSE`,reqId:t.reqId};try{let n=((typeof t.filename==`string`?t.filename.trim():``).replace(/[\r\n\0\\/]+/g,`_`).replace(/^\.+$/,``)||`download`).slice(0,180),r=typeof t.mimeType==`string`&&t.mimeType?t.mimeType:``,i=t.data,a;if(i instanceof Blob)a=i;else if(i instanceof ArrayBuffer)a=new Blob([i],{type:r||`application/octet-stream`});else if(ArrayBuffer.isView(i)){let e=new Uint8Array(new Uint8Array(i.buffer,i.byteOffset,i.byteLength));a=new Blob([e],{type:r||`application/octet-stream`})}else if(typeof i==`string`)a=new Blob([i],{type:r||`text/plain;charset=utf-8`});else throw Error(`Invalid download payload`);await I(n,a),e.result=!0}catch(t){e.error=t?.message||String(t||`Host download failed`)}if(t.reqId)try{this.iframe.contentWindow?.postMessage(e,`*`)}catch{}}else if(t.type===`CALL_ROOT`||t.type===`CALL_INSTANCE`){let e={type:`RESPONSE`,reqId:t.reqId},n=typeof performance<`u`?performance.now():Date.now(),r;this.callsInFlight++;let i=[],a=[],o=[],s=()=>{for(let e of i)this.abortControllers.delete(e)},c=()=>{for(let e of o)try{e()}catch{}o=[]};try{let n=this.deserializeArgs(t.args||[],i),r;if(t.type===`CALL_ROOT`){let e=this.apiFactory[t.method];if(typeof e!=`function`)throw Error(`API method ${t.method} not found`);r=await e(...n)}else{let e=this.instanceRegistry.get(t.id);if(!e)throw Error(`Instance not found or released`);if(typeof e[t.method]!=`function`)throw Error(`Method ${t.method} missing on instance`);r=await e[t.method](...n)}e.result=this.serialize(r);let{result:c,ports:l,cleanups:u}=this.replaceStreamsWithPorts(e.result,s);e.result=c,o=u,a=this.collectTransferables(e,l)}catch(t){r=t,c(),delete e.result,e.error=t?.message||String(t||`Host execution error`)}finally{o.length===0&&s(),this.callsInFlight--;let e=(typeof performance<`u`?performance.now():Date.now())-n;tr(this.pluginName,`api`,e,r)}try{this.iframe.contentWindow?.postMessage(e,`*`,a)}catch(e){c(),s();try{this.iframe.contentWindow?.postMessage({type:`RESPONSE`,reqId:t.reqId,error:`Failed to post message to iframe: `+(e?.message||String(e||`Unknown error`))},`*`)}catch{}console.error(`Failed to post message to iframe:`,e)}}};return this.messageHandlerRef=n,window.addEventListener(`message`,this.messageHandlerRef),this.iframe.srcdoc=cr(this.csp,this.nonce,t),()=>{this.terminate()}}terminate(){this.terminated=!0,this.messageHandlerRef&&=(window.removeEventListener(`message`,this.messageHandlerRef),null),this.iframe&&(this.iframe instanceof HTMLIFrameElement&&Bn(this.iframe),this.iframe.remove()),this.closeActiveStreams(),this.instanceRegistry.clear();for(let e of this.pendingCallbacks.values())e.call?.catch(()=>{}),e.reject(new me);this.pendingCallbacks.clear(),this.abortControllers.clear(),this.callbackWrapperCache.clear()}},dr=t(((e,t)=>{function n(e){return this.__data__.set(e,`__lodash_hash_undefined__`),this}t.exports=n})),fr=t(((e,t)=>{function n(e){return this.__data__.has(e)}t.exports=n})),pr=t(((e,t)=>{var n=w(),r=dr(),i=fr();function a(e){var t=-1,r=e==null?0:e.length;for(this.__data__=new n;++t<r;)this.add(e[t])}a.prototype.add=a.prototype.push=r,a.prototype.has=i,t.exports=a})),mr=t(((e,t)=>{function n(e,t){for(var n=-1,r=e==null?0:e.length;++n<r;)if(t(e[n],n,e))return!0;return!1}t.exports=n})),hr=t(((e,t)=>{function n(e,t){return e.has(t)}t.exports=n})),gr=t(((e,t)=>{var n=pr(),r=mr(),i=hr(),a=1,o=2;function s(e,t,s,c,l,u){var d=s&a,f=e.length,p=t.length;if(f!=p&&!(d&&p>f))return!1;var m=u.get(e),h=u.get(t);if(m&&h)return m==t&&h==e;var g=-1,_=!0,v=s&o?new n:void 0;for(u.set(e,t),u.set(t,e);++g<f;){var y=e[g],b=t[g];if(c)var x=d?c(b,y,g,t,e,u):c(y,b,g,e,t,u);if(x!==void 0){if(x)continue;_=!1;break}if(v){if(!r(t,function(e,t){if(!i(v,t)&&(y===e||l(y,e,s,c,u)))return v.push(t)})){_=!1;break}}else if(!(y===b||l(y,b,s,c,u))){_=!1;break}}return u.delete(e),u.delete(t),_}t.exports=s})),_r=t(((e,t)=>{function n(e){var t=-1,n=Array(e.size);return e.forEach(function(e,r){n[++t]=[r,e]}),n}t.exports=n})),vr=t(((e,t)=>{function n(e){var t=-1,n=Array(e.size);return e.forEach(function(e){n[++t]=e}),n}t.exports=n})),yr=t(((e,t)=>{var n=T(),r=_(),i=u(),a=gr(),o=_r(),s=vr(),c=1,l=2,d=`[object Boolean]`,f=`[object Date]`,p=`[object Error]`,m=`[object Map]`,h=`[object Number]`,g=`[object RegExp]`,v=`[object Set]`,y=`[object String]`,b=`[object Symbol]`,x=`[object ArrayBuffer]`,S=`[object DataView]`,C=n?n.prototype:void 0,w=C?C.valueOf:void 0;function E(e,t,n,u,_,C,T){switch(n){case S:if(e.byteLength!=t.byteLength||e.byteOffset!=t.byteOffset)return!1;e=e.buffer,t=t.buffer;case x:return!(e.byteLength!=t.byteLength||!C(new r(e),new r(t)));case d:case f:case h:return i(+e,+t);case p:return e.name==t.name&&e.message==t.message;case g:case y:return e==t+``;case m:var E=o;case v:var ee=u&c;if(E||=s,e.size!=t.size&&!ee)return!1;var te=T.get(e);if(te)return te==t;u|=l,T.set(e,t);var D=a(E(e),E(t),u,_,C,T);return T.delete(e),D;case b:if(w)return w.call(e)==w.call(t)}return!1}t.exports=E})),br=t(((e,t)=>{function n(e,t){for(var n=-1,r=t.length,i=e.length;++n<r;)e[i+n]=t[n];return e}t.exports=n})),xr=t(((e,t)=>{var n=br(),r=g();function i(e,t,i){var a=t(e);return r(e)?a:n(a,i(e))}t.exports=i})),Sr=t(((e,t)=>{function n(e,t){for(var n=-1,r=e==null?0:e.length,i=0,a=[];++n<r;){var o=e[n];t(o,n,e)&&(a[i++]=o)}return a}t.exports=n})),Cr=t(((e,t)=>{function n(){return[]}t.exports=n})),wr=t(((e,t)=>{var n=Sr(),r=Cr(),i=Object.prototype.propertyIsEnumerable,a=Object.getOwnPropertySymbols;t.exports=a?function(e){return e==null?[]:(e=Object(e),n(a(e),function(t){return i.call(e,t)}))}:r})),Tr=t(((e,t)=>{t.exports=v()(Object.keys,Object)})),Er=t(((e,t)=>{var n=x(),r=Tr(),i=Object.prototype.hasOwnProperty;function a(e){if(!n(e))return r(e);var t=[];for(var a in Object(e))i.call(e,a)&&a!=`constructor`&&t.push(a);return t}t.exports=a})),Dr=t(((e,t)=>{var n=m(),r=Er(),i=h();function a(e){return i(e)?n(e):r(e)}t.exports=a})),Or=t(((e,t)=>{var n=xr(),r=wr(),i=Dr();function a(e){return n(e,i,r)}t.exports=a})),kr=t(((e,t)=>{var n=Or(),r=1,i=Object.prototype.hasOwnProperty;function a(e,t,a,o,s,c){var l=a&r,u=n(e),d=u.length;if(d!=n(t).length&&!l)return!1;for(var f=d;f--;){var p=u[f];if(!(l?p in t:i.call(t,p)))return!1}var m=c.get(e),h=c.get(t);if(m&&h)return m==t&&h==e;var g=!0;c.set(e,t),c.set(t,e);for(var _=l;++f<d;){p=u[f];var v=e[p],y=t[p];if(o)var b=l?o(y,v,p,t,e,c):o(v,y,p,e,t,c);if(!(b===void 0?v===y||s(v,y,a,o,c):b)){g=!1;break}_||=p==`constructor`}if(g&&!_){var x=e.constructor,S=t.constructor;x!=S&&`constructor`in e&&`constructor`in t&&!(typeof x==`function`&&x instanceof x&&typeof S==`function`&&S instanceof S)&&(g=!1)}return c.delete(e),c.delete(t),g}t.exports=a})),Ar=t(((e,t)=>{t.exports=p()(d(),`DataView`)})),jr=t(((e,t)=>{t.exports=p()(d(),`Promise`)})),Mr=t(((e,t)=>{t.exports=p()(d(),`Set`)})),Nr=t(((e,t)=>{t.exports=p()(d(),`WeakMap`)})),Pr=t(((e,t)=>{var n=Ar(),r=ee(),i=jr(),a=Mr(),o=Nr(),s=l(),c=E(),u=`[object Map]`,d=`[object Object]`,f=`[object Promise]`,p=`[object Set]`,m=`[object WeakMap]`,h=`[object DataView]`,g=c(n),_=c(r),v=c(i),y=c(a),b=c(o),x=s;(n&&x(new n(new ArrayBuffer(1)))!=h||r&&x(new r)!=u||i&&x(i.resolve())!=f||a&&x(new a)!=p||o&&x(new o)!=m)&&(x=function(e){var t=s(e),n=t==d?e.constructor:void 0,r=n?c(n):``;if(r)switch(r){case g:return h;case _:return u;case v:return f;case y:return p;case b:return m}return t}),t.exports=x})),Fr=t(((e,t)=>{var n=f(),r=gr(),i=yr(),a=kr(),o=Pr(),s=g(),c=C(),l=b(),u=1,d=`[object Arguments]`,p=`[object Array]`,m=`[object Object]`,h=Object.prototype.hasOwnProperty;function _(e,t,f,g,_,v){var y=s(e),b=s(t),x=y?p:o(e),S=b?p:o(t);x=x==d?m:x,S=S==d?m:S;var C=x==m,w=S==m,T=x==S;if(T&&c(e)){if(!c(t))return!1;y=!0,C=!1}if(T&&!C)return v||=new n,y||l(e)?r(e,t,f,g,_,v):i(e,t,x,f,g,_,v);if(!(f&u)){var E=C&&h.call(e,`__wrapped__`),ee=w&&h.call(t,`__wrapped__`);if(E||ee){var te=E?e.value():e,D=ee?t.value():t;return v||=new n,_(te,D,f,g,v)}}return T?(v||=new n,a(e,t,f,g,_,v)):!1}t.exports=_})),Ir=t(((e,t)=>{var n=Fr(),r=S();function i(e,t,a,o,s){return e===t?!0:e==null||t==null||!r(e)&&!r(t)?e!==e&&t!==t:n(e,t,a,o,i,s)}t.exports=i})),Lr=t(((e,t)=>{var n=Ir();function r(e,t){return n(e,t)}t.exports=r})),Rr=0;function U(){Rr++}function zr(e,t){if(t?.length===e.length&&t.pluginAccess===Rr)return t;let n=new Set;for(let t=0;t<e.length;t++){let r=e[t];r.chaId||=N(),n.has(r.chaId)&&(console.warn(`Duplicate chaId found: ${r.chaId}. Assigning new ID.`),r.chaId=N()),n.add(r.chaId);for(let e=0;e<r.chats.length;e++){let t=r.chats[e];t&&(t.id||=N(),n.has(t.id)&&(console.warn(`Duplicate chat ID found: ${t.id}. Assigning new ID.`),t.id=N()),n.add(t.id),t.fmIndex??=r.firstMsgIndex??-1,t.localLore||=[])}}return{length:e.length,pluginAccess:Rr}}var Br=[`name`,`lastDate`,`folderId`,`modules`],Vr=new Set([`id`,...Br,`_placeholder`,`_stub`,`isStreaming`,`activeStreamingDisplayOptimizationMode`]);function W(e){return!!e&&typeof e==`object`&&e._placeholder===!0}function Hr(e){let t=2166136261,n=16777619;for(let r=0;r<e.length;r++){let i=e.charCodeAt(r);t=Math.imul(t^i,16777619),n=Math.imul(n^i,789269053)+2654435769}return`${e.length}:${(t>>>0).toString(16)}:${(n>>>0).toString(16)}`}function Ur(e){let t={};for(let n of Object.keys(e))Vr.has(n)||(t[n]=e[n]);return JSON.stringify(t)}function Wr(e){return Hr(Ur(e))}function Gr(e){for(let t of Object.keys(e)){if(Vr.has(t))continue;let n=e[t];if(n!=null&&(t!==`message`&&t!==`localLore`||!Array.isArray(n)||n.length!==0)&&(t!==`note`||n!==``)&&(t!==`fmIndex`||n!==-1))return!1}return!0}function Kr(e,t){for(let n of Br)n in t?e[n]=t[n]:n in e&&delete e[n]}function qr(e,t={}){let n=t.cacheLimitBytes??100663296,r=new Map,i=0,a=new Map,o=new Map,s=(e,t)=>`${e}/${t}`;function c(e,t){let o=r.get(e);o&&(r.delete(e),i-=o.bytes),t.bytes<=n&&(r.set(e,t),i+=t.bytes);for(let[e,t]of r){if(i<=n)break;r.delete(e),i-=t.bytes}a.size>=8192&&!a.has(e)&&a.delete(a.keys().next().value),a.set(e,t.fp)}async function l(t,n,i){let a=s(t,i),l=r.get(a);if(l)return r.delete(a),r.set(a,l),l;let u=o.get(a);if(u)return u;let d=e(t,n,i).then(e=>{if(o.get(a)!==d||!e||!Array.isArray(e.message)||e.id&&e.id!==i)return null;e.id=i,e.isStreaming=!1,delete e._placeholder,delete e._stub;let t=Ur(e),n={body:e,fp:Hr(t),bytes:t.length*2};return c(a,n),n});o.set(a,d);try{return await d}finally{o.get(a)===d&&o.delete(a)}}function u(e,t){let n={...t};return Kr(n,e),n.id=e.id,n}return{async loadChat(e,t,n){if(!n?.id)return null;let r=await l(e,t,n.id);return r?u(n,r.body):null},async fillChats(e,t,n={}){let i={filled:0,left:0,loadedBytes:0};if(!Array.isArray(e)||!t)return i;let o=n.loadBudgetBytes??1/0,c=Math.max(1,n.concurrency??6),d=[];for(let n=0;n<e.length;n++){let o=e[n];if(!W(o)||!o.id)continue;let c=r.get(s(t,o.id));c?(r.delete(s(t,o.id)),r.set(s(t,o.id),c),e[n]=u(o,c.body),a.set(s(t,o.id),c.fp),i.filled++):d.push(n)}let f=0;await Promise.all(Array.from({length:Math.min(c,d.length)},async()=>{for(;f<d.length;){if(i.loadedBytes>=o)return;let n=d[f++],r=e[n];try{let a=await l(t,n,r.id);a&&(e[n]=u(r,a.body),i.filled++,i.loadedBytes+=a.bytes)}catch(e){console.warn(`[plugin] failed to load a chat for a plugin copy`,e)}}}));for(let t of e)W(t)&&i.left++;return i},handedOutFingerprint(e,t){return a.get(s(e,t))},invalidate(e,t){if(e===void 0){r.clear(),o.clear(),i=0,a.clear();return}let n=t===void 0?`${e}/`:s(e,t);for(let e of o.keys())(t===void 0?e.startsWith(n):e===n)&&o.delete(e);for(let[e,a]of r)(t===void 0?e.startsWith(n):e===n)&&(r.delete(e),i-=a.bytes);for(let e of[...a.keys()])(t===void 0?e.startsWith(n):e===n)&&a.delete(e)},stats(){return{entries:r.size,bytes:i,handedOut:a.size}}}}function Jr(e,t,n){if(!t)return{chat:e,outcome:`new`};let r=W(t);if(W(e))return Gr(e)||console.warn(`[plugin] edits to the body of a chat that was not loaded were ignored; read it with getChatFromIndex first`),Kr(t,e),{chat:t,outcome:`unchanged`};if(t.id&&n.isGenerating?.(t.id))return!r&&n.equal(e,t)?{chat:t,outcome:`unchanged`}:{chat:t,outcome:`deferred`};if(r){let r=t.id?n.hydrator.handedOutFingerprint(n.chaId,t.id):void 0;return r!==void 0&&r===Wr(e)?(Kr(t,e),{chat:t,outcome:`unchanged`}):r===void 0&&(!Array.isArray(e.message)||e.message.length===0)?(console.warn(`[plugin] a chat that was not loaded was written back without messages — kept the stored chat (read it with getChatFromIndex first)`),{chat:t,outcome:`refused`}):(!e.id&&t.id&&(e.id=t.id),delete e._placeholder,{chat:e,outcome:`changed`})}return n.equal(e,t)?{chat:t,outcome:`unchanged`}:(!e.id&&t.id&&(e.id=t.id),{chat:e,outcome:`changed`})}function Yr(e,t,n){let r=new Map;for(let e of t??[])e?.id&&!r.has(e.id)&&r.set(e.id,e);let i=new Set,a=[],o=[];for(let t of e){if(!t||typeof t!=`object`){a.push(t);continue}let e=t.id&&!i.has(t.id)?r.get(t.id):void 0;t.id&&i.add(t.id);let{chat:s,outcome:c}=e?Jr(t,e,n):{chat:t,outcome:`new`};a.push(s),o.push({chatId:t.id,outcome:c,incoming:t})}return{chats:a,entries:o}}function Xr(e){return e?.chatId?`id:${e.chatId}`:`v:${e?.role}\u0000${e?.time??``}\u0000${e?.data??``}`}function Zr(e,t,n,r=6e4){let i=t.filter(e=>typeof e?.time==`number`&&e.time>=n-r);if(i.length===0)return e;let a=new Map(i.map(e=>[Xr(e),e])),o=new Set,s=e.map(e=>{let t=Xr(e),n=a.get(t);return n?(o.add(t),n):e});for(let e of i)o.has(Xr(e))||s.push(e);return s}var Qr=e(Lr(),1),G=qr((e,t,n)=>Pe(e,t,n),{cacheLimitBytes:(Je?32:96)*1024*1024});typeof window<`u`&&window.addEventListener(`risu-sync-data-arrived`,()=>G.invalidate());var $r=50331648;async function ei(e){return!e?.chaId||!Array.isArray(e.chats)||await G.fillChats(e.chats,e.chaId,{concurrency:Je?2:6}),e}async function ti(e){let t={filled:0,left:0,loadedBytes:0};if(!Array.isArray(e.characters))return t;let n=j.db.characters?.[r(A)]?.chaId,i=[...e.characters].sort((e,t)=>Number(t?.chaId===n)-Number(e?.chaId===n));for(let e of i){if(!e?.chaId||!Array.isArray(e.chats))continue;let r=!!n&&e.chaId===n,i=await G.fillChats(e.chats,e.chaId,{concurrency:Je?2:6,loadBudgetBytes:r?void 0:Math.max(0,$r-t.loadedBytes)});t.filled+=i.filled,t.left+=i.left,t.loadedBytes+=i.loadedBytes}return t.left>0&&console.warn(`[plugin] getDatabase(): ${t.left} chat(s) were not loaded (over the ${$r/1024/1024}MB read budget) and keep _placeholder: true — read them with getChatFromIndex`),t}async function ni(e,t,n){return G.loadChat(e,t,n)}function ri(e){return{chaId:e,hydrator:G,isGenerating:e=>Ue(Be(e)),equal:(e,t)=>(0,Qr.default)(e,t)}}function ii(e,t){if(e!==r(A))return!1;let n=j.db.characters?.[e];return!!t&&n?.chats?.[n.chatPage]?.id===t}function ai(e){return(j.db.characters??[]).findIndex(t=>t?.chaId===e)}function oi(e,t,n){for(let n of t)n.chatId&&(n.outcome===`changed`||n.outcome===`new`?(G.invalidate(e,n.chatId),pt(e,n.chatId)):n.outcome===`deferred`&&pi(e,n.chatId,n.incoming).catch(e=>{console.warn(`[plugin] a chat write held during generation was not applied`,e)}));n.trackCharacter&&ht(e),yt()}function si(e,t){if(!e||typeof e!=`object`||!Array.isArray(e.chats)||!t?.chaId||e.chaId!==void 0&&e.chaId!==t.chaId)return[];let{chats:n,entries:r}=Yr(e.chats,t.chats,ri(t.chaId));return e.chats=n.map(e=>e&&typeof e==`object`&&!W(e)?Ye(e):e),r}function ci(e,t){if(U(),!e)return;let n=ai(e);oi(e,t,{trackCharacter:n!==-1&&n!==r(A)})}function li(e,t){let n=j.db.characters?.[e];if(!n)return;let r=si(t,n);j.db.characters[e]=t,ci(j.db.characters[e]?.chaId??n.chaId,r)}function ui(e){if(!Array.isArray(e))return()=>{};U();let t=new Map;for(let e of j.db.characters??[])e?.chaId&&!t.has(e.chaId)&&t.set(e.chaId,e);let n=[];for(let r of e){let e=r?.chaId?t.get(r.chaId):void 0;e&&r!==e&&n.push({chaId:e.chaId,entries:si(r,e)})}return()=>{for(let{chaId:e,entries:t}of n)ci(e,t)}}var di=9e5;function fi(e){return new Promise(t=>{let n,r=!1,i=e=>{r||(r=!0,clearTimeout(a),queueMicrotask(()=>n?.()),t(e))},a=setTimeout(()=>i(!1),di);n=Ve.subscribe(oe(`plugin-chat-wait-generation`,t=>{t.has(e)||i(!0)}))})}async function pi(e,t,n){let i=Be(t),a=r(Ve).get(i)?.startedAt??Date.now();if(Ue(i)&&Le()){if(Le(i)&&!He(i)){hi(e,t,n,a);return}mi(e,t,n,i,a).catch(e=>{console.warn(`[plugin] a chat write held during generation was not applied`,e)})}else await mi(e,t,n,i,a)}async function mi(e,t,n,r,i){for(let e=0;e<8&&Ue(r);e++){if(!await fi(r))throw Error(`chat is still generating; the plugin write was dropped`);await Promise.resolve()}hi(e,t,n,i)}function hi(e,t,n,a){let o=ai(e);if(o===-1)return;let s=j.db.characters[o],c=(s.chats??[]).findIndex(e=>e?.id===t);if(c===-1)return;let l=s.chats[c],u={...n,id:t};W(l)||(u.message=Zr(Array.isArray(n.message)?n.message:[],i(l.message??[]),a));let{chat:d,outcome:f}=Jr(u,l,{...ri(e),isGenerating:()=>!1});(f===`changed`||f===`new`)&&(U(),s.chats[c]=Ye(d)),oi(e,[{chatId:t,outcome:f,incoming:u}],{trackCharacter:o!==r(A)})}async function gi(e,t,n){Ge();let a=j.db.characters?.[e],o=a?.chats?.[t];if(!a||!o||!n||typeof n!=`object`)return;!n.id&&o.id&&(n.id=o.id);let s=a.chaId;n.id&&n.id!==o.id&&!W(n)&&a.chats.some((e,r)=>r!==t&&e?.id===n.id)&&(n={...n,id:o.id||N()});let c=n.id===o.id;if(W(n)){if(!c||!Gr(n))throw Error(`setChatToIndex: this chat is not loaded; read it with getChatFromIndex first`);Kr(o,n),oi(s,[],{trackCharacter:e!==r(A)});return}let{chat:l,outcome:u}=Jr(n,c?o:void 0,ri(s));if(u===`refused`)throw Error(`setChatToIndex: this chat is not loaded; read it with getChatFromIndex first`);if(u===`deferred`){await pi(s,o.id,n);return}if(u===`unchanged`){oi(s,[],{trackCharacter:e!==r(A)});return}U(),a.chats[t]=Ye(l);let d=a.chats[t];!c&&o.id&&G.invalidate(s,o.id),d.id&&G.invalidate(s,d.id),!ii(e,d.id)&&d.id&&await Fe(s,t,d.id,i(d)),oi(s,[],{trackCharacter:e!==r(A)})}function _i(e,t,n){return async(r,i)=>{let a=t.begin(),o=n.begin(i),s=()=>{a.end(),o()};i?.addEventListener(`abort`,s,{once:!0});try{let t=await e(r,i);return o(),t&&t.content instanceof ReadableStream?{...t,content:a.wrapContent(t.content)}:(i?.removeEventListener(`abort`,s),a.end(),t)}catch(e){throw i?.removeEventListener(`abort`,s),o(),a.end(),e}}}function vi(e,t){let n=e.fetchStarted();return t().then(e=>(n(e?.status),e))}var yi=3e3,bi=1e4;function xi(e){let t=(e.headers?.get?.(`content-type`)??``).toLowerCase();return t.includes(`text/event-stream`)||t.includes(`ndjson`)}function Si(){let e=`The plugin left this response open after its reply ended; closed by RisuPost.`;try{return new DOMException(e,`AbortError`)}catch{let t=Error(e);return t.name=`AbortError`,t}}function Ci(e=yi,t=bi,n=Date.now){let r=0,i=new Set,a,o=e=>{a!==void 0&&clearTimeout(a),a=setTimeout(s,e)};function s(){if(a=void 0,r>0)return;let e=n(),s=1/0;for(let n of[...i]){let r=e-n.lastChunkAt;r<t?s=Math.min(s,t-r):(i.delete(n),n.close())}i.size>0&&s!==1/0&&o(Math.max(s,50))}let c=()=>{r=Math.max(0,r-1),!(r>0||i.size===0)&&o(e)};return{begin(){r++,a!==void 0&&(clearTimeout(a),a=void 0);let e=!1,t=()=>{e||(e=!0,c())};return{end:t,wrapContent(e){let n=e.getReader();return new ReadableStream({async pull(e){try{let r=await n.read();r.done?(t(),e.close()):e.enqueue(r.value)}catch(n){t(),e.error(n)}},cancel(e){return t(),n.cancel(e)}})}}},active:()=>r,openCount:()=>i.size,track(t,s){if(!s||!(t instanceof Response)||!t.body||!xi(t))return t;let c=t.body.getReader(),l=!1,u,d={lastChunkAt:n(),close(){if(!l){l=!0;try{u?.error(Si())}catch{}c.cancel().catch(()=>{})}}},f=()=>{l=!0,i.delete(d)};i.add(d),r===0&&a===void 0&&o(e);let p=new ReadableStream({start(e){u=e},async pull(e){try{let t=await c.read();if(l)return;t.done?(f(),e.close()):(d.lastChunkAt=n(),e.enqueue(t.value))}catch(t){if(l)return;f();try{e.error(t)}catch{}}},cancel(e){return f(),c.cancel(e)}},{highWaterMark:0});return new Response(p,{status:t.status,statusText:t.statusText,headers:t.headers})}}}function wi(e){if(typeof e!=`string`||!e)return``;try{let t=new URL(e);if(t.origin&&t.origin!==`null`)return t.origin+t.pathname}catch{}return e.split(/[?#]/,1)[0]}function Ti(e){let t=e.now??(()=>Date.now()),n=new Map;function r(r){if(n.has(r))return;let i=t(),a=null,o=null,s=!1,c=()=>{s=!0,o&&clearTimeout(o),o=null,n.get(r)===c&&n.delete(r)},l=()=>{if(o=null,s)return;let n=t(),u=n-i<3e4&&e.busy(r);e.live()||u?a=null:a===null&&(a=n),a!==null&&n-a>=2e3?(c(),Promise.resolve().then(()=>e.restart(r)).catch(e=>{console.error(`[RisuAI Plugin: ${r}] Restart after back failed:`,e)})):o=setTimeout(l,250)};n.set(r,c),l()}function i(e){n.get(e)?.()}return{schedule:r,cancel:i,pending:e=>n.has(e)}}var Ei=67108864,K=new Map,Di=0;function Oi(e){let t=K.get(e);if(t)return K.delete(e),K.set(e,t),t.items;let n=Tt(e);return n&&ji(e,n),n??void 0}var ki=Symbol(`risu.plugin.hydrated`);function Ai(e,t){Object.defineProperty(e,ki,{value:t,enumerable:!1,configurable:!0,writable:!0})}function ji(e,t){let n=0;for(let e of t)for(let t of e)n+=t.length*2;if(n>Ei)return;let r=K.get(e);r&&(K.delete(e),Di-=r.bytes),K.set(e,{items:t,bytes:n}),Di+=n;for(let[e,t]of K){if(Di<=Ei)break;K.delete(e),Di-=t.bytes}}async function Mi(e){let t=Oi(e.id);if(t)return t;let n=await St(e);return ji(e.id,n),n}var Ni=4096,q=new Map;function Pi(e){let t=2166136261,n=16777619,r=e.map(e=>e.join(`\0`)).join(``);for(let e=0;e<r.length;e++){let i=r.charCodeAt(e);t=Math.imul(t^i,16777619),n=Math.imul(n^i,789269053)+2654435769}return`${e.length}:${(t>>>0).toString(16)}:${(n>>>0).toString(16)}`}function Fi(e,t){q.size>=Ni&&q.delete(q.keys().next().value),q.set(e,Pi(t))}function Ii(e,t){let n=q.get(e.id);if(n!==void 0)return n===Pi(t);let r=Oi(e.id);return!!r&&Bi(r,t)}function Li(e,t,n,r,i){if(Ii(e,n))return`restore`;let a=t[ki];return a!==void 0&&a!==e.id?(console.warn(`[plugin] ${i} asset list was written from a stale read (manifest ${a} → ${e.id}) — keeping the stored manifest, discarding the write`),`discard`):a===e.id||!r&&q.has(e.id)?`inline`:(console.warn(`[plugin] ${i} asset list was written from a lazy (never hydrated) read — keeping the stored manifest, discarding the write`),`discard`)}async function Ri(e){if(!e||Array.isArray(e.additionalAssets)||!e.additionalAssetManifest)return e;try{let t=await Mi(e.additionalAssetManifest);Fi(e.additionalAssetManifest.id,t),Ai(e,e.additionalAssetManifest.id),e.additionalAssets=t.map(e=>[...e]),delete e.additionalAssetManifest}catch(e){console.warn(`[plugin] failed to load character assets for plugin snapshot`,e)}return e}function zi(e){if(!e||Array.isArray(e.additionalAssets)||!e.additionalAssetManifest)return e;let t=Oi(e.additionalAssetManifest.id);return t&&(Fi(e.additionalAssetManifest.id,t),Ai(e,e.additionalAssetManifest.id),e.additionalAssets=t.map(e=>[...e]),delete e.additionalAssetManifest),e}function Bi(e,t){if(e.length!==t.length)return!1;for(let n=0;n<e.length;n++){let r=e[n],i=t[n];if(r.length!==i.length)return!1;for(let e=0;e<r.length;e++)if(r[e]!==i[e])return!1}return!0}function Vi(e,t){let n=t?.additionalAssetManifest;return!e||!n||!Array.isArray(e.additionalAssets)||(Li(n,e,e.additionalAssets,!!e.additionalAssetManifest,`character`)===`inline`?delete e.additionalAssetManifest:(delete e.additionalAssets,e.additionalAssetManifest=n)),e}async function Hi(e){if(!e||Array.isArray(e.assets)||!e.assetManifest)return e;try{let t=await Mi(e.assetManifest);Fi(e.assetManifest.id,t),Ai(e,e.assetManifest.id),e.assets=t.map(e=>[...e]),delete e.assetManifest}catch(e){console.warn(`[plugin] failed to load module assets for plugin snapshot`,e)}return e}async function Ui(e){let t=[...Array.isArray(e.modules)?e.modules:[],...Array.isArray(e.personas)?e.personas.map(e=>e?.embeddedModule):[]],n=Array.isArray(e.characters)?e.characters:[];await Promise.all([...t.map(e=>Hi(e)),...n.map(e=>Ri(e))])}function Wi(e,t){let n=t?.assetManifest;return!e||!n||!Array.isArray(e.assets)||(Li(n,e,e.assets,!!e.assetManifest,`module`)===`inline`?delete e.assetManifest:(delete e.assets,e.assetManifest=n)),e}function Gi(e,t,n){if(!Array.isArray(t)||!n)return t;if(e===`characters`){let e=new Map((n.characters??[]).map(e=>[e?.chaId,e]));for(let n of t)n&&n.chaId!==void 0&&Vi(n,e.get(n.chaId))}else if(e===`modules`){let e=new Map((n.modules??[]).map(e=>[e?.id,e]));for(let n of t)n&&Wi(n,e.get(n.id))}else if(e===`personas`){let e=new Map((n.personas??[]).map(e=>[e?.id,e]));t.forEach((t,r)=>{let i=(t?.id===void 0?void 0:e.get(t.id))??n.personas?.[r];t?.embeddedModule&&i?.embeddedModule&&Wi(t.embeddedModule,i.embeddedModule)})}return t}var Ki=`pluginCustomStorage`;function qi(){return new Proxy({},{get(e,t){if(typeof t==`string`)return qt(t)??void 0},set(e,t,n){return typeof t==`string`&&z(t,n),!0},deleteProperty(e,t){return typeof t==`string`&&Jt(t),!0},has(e,t){return typeof t==`string`&&Ut(t)},ownKeys(){return Wt()},getOwnPropertyDescriptor(e,t){if(typeof t==`string`&&Ut(t))return{value:qt(t)??void 0,writable:!0,enumerable:!0,configurable:!0}}})}function Ji(e){if(e&&typeof e==`object`)for(let[t,n]of Object.entries(e))z(t,n)}function Yi(e){return e?.nodeOnlyFullStorageAccess===!0}function Xi(e,t){return e===`pluginCustomStorage`&&(Ji(t),!0)}async function Zi(e,t,n){let r=await t(e),i=[...n.get()];for(let e of r){let t=i.findIndex(t=>t.name===e.name);t===-1?i.push(e):i[t]=e}n.set(i)}a();var Qi=new Map,J=[],$i=class e{#e;#t;pluginName;__classType=`REMOTE_REQUIRED`;constructor(e,t=``,n){if(e.getAttribute(`freezed`))throw Error(`This element cannot be accessed by SafeELement`);this.#e=e,this.#t=n??e,this.pluginName=t}appendChild(e){this.#e.appendChild(e.#e)}removeChild(e){this.#e.removeChild(e.#e)}replaceChild(e,t){this.#e.replaceChild(e.#e,t.#e)}replaceWith(e){this.#e.replaceWith(e.#e)}cloneNode(t=!1){let n=this.#e.cloneNode(t);return new e(n,this.pluginName)}prepend(e){this.#e.prepend(e.#e)}remove(){this.#e.remove()}innerText(){return this.#e.innerText}textContent(){return this.#e.textContent}setTextContent(e){this.#e.textContent=e}setInnerText(e){this.#e.innerText=e}setAttribute(e,t){if(!e.startsWith(`x-`))throw Error(`Can only set attributes starting with 'x-' for security reasons. for other attributes, use dedicated methods.`);this.#e.setAttribute(e,t)}getAttribute(e){if(!e.startsWith(`x-`))throw Error(`Can only get attributes starting with 'x-' for security reasons. for other attributes, use dedicated methods.`);return this.#e.getAttribute(e)}setStyle(e,t){this.#e.style[e]=t}getStyle(e){return this.#e.style[e]}getStyleAttribute(){return this.#e.getAttribute(`style`)||``}setStyleAttribute(e){this.#e.setAttribute(`style`,e)}addClass(e){this.#e.classList.add(e)}removeClass(e){this.#e.classList.remove(e)}setClassName(e){this.#e.className=e}getClassName(){return this.#e.className}hasClass(e){return this.#e.classList.contains(e)}focus(){this.#e.focus()}getChildren(){let t=[];return this.#e.childNodes.forEach(n=>{n instanceof HTMLElement&&t.push(new e(n,this.pluginName))}),new ta(t)}getParent(){return this.#e.parentElement?new e(this.#e.parentElement,this.pluginName):null}getInnerHTML(){return this.#e.innerHTML}getOuterHTML(){return this.#e.outerHTML}clientHeight(){return this.#e.clientHeight}clientWidth(){return this.#e.clientWidth}clientTop(){return this.#e.clientTop}clientLeft(){return this.#e.clientLeft}nodeName(){return this.#e.nodeName}nodeType(){return this.#e.nodeType}querySelectorAll(t){let n=this.#e.querySelectorAll(t),r=[];return n.forEach(t=>{t instanceof HTMLElement&&r.push(new e(t,this.pluginName))}),new ta(r)}querySelector(t){let n=this.#e.querySelector(t);return n instanceof HTMLElement?new e(n,this.pluginName):null}getElementById(e){return this.querySelector(`#`+e)}getElementsByClassName(e){return this.querySelectorAll(`.`+e)}getClientRects(){return this.#e.getClientRects()}getBoundingClientRect(){return this.#e.getBoundingClientRect()}setInnerHTML(e){let t=_e.sanitize(e);this.#e.innerHTML=t}setOuterHTML(e){let t=_e.sanitize(e);this.#e.outerHTML=t}scrollIntoView(e){this.#e.scrollIntoView(e)}#n=new Map;async addEventListener(e,t,n){let r=typeof n==`boolean`?{capture:n}:n||{};e===`wheel`&&(r={...r,passive:!0});let i=[`click`,`dblclick`,`contextmenu`,`mousedown`,`mouseup`,`mousemove`,`mouseover`,`mouseleave`,`pointercancel`,`pointerdown`,`pointerenter`,`pointerleave`,`pointermove`,`pointerout`,`pointerover`,`pointerup`,`scroll`,`scrollend`,`wheel`],a=[`keydown`,`keyup`,`keypress`],o=N(),s=e=>e instanceof MouseEvent?{type:e.type,clientX:e.clientX,clientY:e.clientY,button:e.button,buttons:e.buttons,altKey:e.altKey,ctrlKey:e.ctrlKey,shiftKey:e.shiftKey,metaKey:e.metaKey}:e instanceof KeyboardEvent?{type:e.type,key:e.key,code:e.code,repeat:e.repeat,altKey:e.altKey,ctrlKey:e.ctrlKey,shiftKey:e.shiftKey,metaKey:e.metaKey}:{type:e.type};if(i.includes(e)){let n={pluginName:this.pluginName,eventTarget:this.#t,type:e,listener:e=>{t(s(e))},options:r};return this.#n.set(o,n),J.push(n),n.eventTarget.addEventListener(n.type,n.listener,n.options),o}if(a.includes(e)){let n={pluginName:this.pluginName,eventTarget:this.#t,type:e,listener:e=>{let n=0;try{n=crypto.getRandomValues(new Uint32Array(1))[0]/100%100}catch{}setTimeout(()=>{t(s(e))},n)},options:r};return this.#n.set(o,n),J.push(n),n.eventTarget.addEventListener(n.type,n.listener,n.options),o}throw Error(`Event listener of type '${e}' is not allowed for security reasons.`)}removeEventListener(e,t,n){let r=this.#n.get(t);if(r){r.eventTarget.removeEventListener(r.type,r.listener,r.options);let e=J.indexOf(r);e!==-1&&J.splice(e,1),this.#n.delete(t)}}matches(e){return this.#e.matches(e)}},ea=class extends $i{__classType=`REMOTE_REQUIRED`;constructor(e,t=``){super(e.documentElement,t,e)}createElement(e){return Lt.includes(e.toLowerCase())||(console.warn(`Creation of <${e}> elements is restricted. Creating a <div> instead.`),e=`div`),e.toLowerCase()===`a`&&console.warn(`<a> can be created but href attribute cannot be set directly for security reasons. Use .createAnchorElement(href: string) to create safe anchor elements.`),new $i(document.createElement(e),this.pluginName)}createAnchorElement(e){let t=document.createElement(`a`);try{let n=new URL(e);if(n.protocol!==`http:`&&n.protocol!==`https:`)throw Error(`Invalid protocol`);t.setAttribute(`href`,n.toString())}catch{console.warn(`Invalid URL provided for anchor element: ${e}. Setting href to '#' instead.`),t.setAttribute(`href`,`#`)}return new $i(t,this.pluginName)}},ta=class{#e;__classType=`REMOTE_REQUIRED`;constructor(e=[]){this.#e=e}at(e){return this.#e.at(e)}length(){return this.#e.length}push(e){this.#e.push(e)}},na=class{__classType=`REMOTE_REQUIRED`;#e;#t;#n;#r;constructor(e,t,n,r){this.#e=e,this.#t=t,this.#n=new ta(n),this.#r=new ta(r)}getType(){return this.#e}getTarget(){return this.#t}getAddedNodes(){return this.#n}getRemovedNodes(){return this.#r}},ra=class{#e;__classType=`REMOTE_REQUIRED`;constructor(e,t=``){this.#e=new MutationObserver(n=>{let r=n.flatMap(e=>{let n=e.target.nodeType===Node.ELEMENT_NODE?e.target:e.target.parentElement;if(!n)return[];let r=e=>{let n=[];return e.forEach(e=>{e instanceof HTMLElement&&n.push(new $i(e,t))}),n};return[{type:e.type,target:new $i(n,t),addedNodes:r(e.addedNodes),removedNodes:r(e.removedNodes)}]}),i=new ta([]);for(let e of r)i.push(new na(e.type,e.target,e.addedNodes,e.removedNodes));e(i)})}observe(e,t){let n=N();e.setAttribute(`x-identifier`,n);let r=document.querySelector(`[x-identifier="${n}"]`);r&&(this.#e.observe(r,t),e.setAttribute(`x-identifier`,``))}disconnect(){this.#e.disconnect()}},ia=(e,t)=>()=>{let n=t.findIndex(t=>t.id===e);n!==-1&&t.splice(n,1)},aa=e=>{let t=O.findIndex(t=>t.id===e);t!==-1&&O.splice(t,1)},oa=e=>{for(let t=O.length-1;t>=0;t--)O[t].pluginName===e&&O.splice(t,1)},sa=new Map;function ca(e){let t=sa.get(e);if(t)return t;let n=Y.findIndex(t=>t.name===e);if(n===-1)return Promise.resolve();let[r]=Y.splice(n,1),i=la(r).finally(()=>sa.delete(e));return sa.set(e,i),i}async function la(e){let t=e.name,n=e.lifetime.close();if(n.length){let e=[];for(let r of n)try{let t=r();t instanceof Promise&&e.push(t)}catch(e){console.error(`Error in unload callback for plugin ${t}:`,e)}e.length>0&&await Promise.any([Promise.allSettled(e),ot(1e3)])}for(let e=J.length-1;e>=0;e--){let n=J[e];n.pluginName===t&&(n.eventTarget.removeEventListener(n.type,n.listener,n.options),J.splice(e,1))}try{e?.host?.terminate()}catch(e){console.error(`Error terminating plugin ${t}:`,e)}nr(t)}var ua=`cache/plugin-permissions/state.json`,da=!1,fa=e=>new Promise(t=>{let n=!1,r,i=()=>{n||(n=!0,r?.(),e.removeEventListener(`abort`,i),t())};e.addEventListener(`abort`,i),r=ae.subscribe(oe(`plugin-permission-wait-alert`,e=>{e.type===`none`&&i()})),n&&r()}),pa=Ae({read:()=>At(ua),write:e=>jt(ua,e),remove:()=>Nt(ua),prompt:async e=>{let{default:t}=await o(async()=>{let{default:e}=await import(`./PluginPermissionDialog-CJZmZ2Xq.js`);return{default:e}},__vite__mapDeps([0,1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,17,18])),{default:n}=await o(async()=>{let{default:e}=await import(`./GuardedRoot-BZypwT5Q.js`);return{default:e}},__vite__mapDeps([19,20,1,2,3,13,9,5,4,8]));if(await fa(e.signal),e.signal.aborted)return null;da=!0,_a();try{return await new Promise(r=>{let i=!1,a=e=>{i||(i=!0,Gn(null),r(e),setTimeout(()=>{s(o)},300))},o=c(n,{target:document.body,props:{component:t,props:{prompt:e,onDone:a},where:`plugin-permission`,onfail:()=>{i||(i=!0,Gn(null),r(null))},ondismiss:()=>{s(o)}}});Gn(()=>a(null))})}finally{Gn(null),da=!1,_a()}},onDenied:e=>et(y.pluginPermissionDenyGuide.replace(`{}`,e.join(`", "`)))});typeof window<`u`&&window.addEventListener(`pagehide`,()=>pa.cancelAll());var ma=!1,ha=!1;function ga(e){e.style.zIndex=ma||da?`40`:`1000`}function _a(){for(let e of V)ga(e)}function va(){ha||(ha=!0,ae.subscribe(oe(`plugin-alert-layer`,e=>{ma=e.type!==`none`;for(let e of V)ga(e)})))}async function ya(){await pa.resetAll()}async function ba(e){let t=j.db.plugins?.find(t=>t.name===e);t?.script&&await pa.resetScript(await st(new TextEncoder().encode(t.script)))}var xa=[`risuai.xyz`,`risuai.net`,`sionyw.com`],Sa=[`x-api-key`,`authorization`,`proxy-authorization`],Ca=(e,t,n)=>{let a=za(),o=je(t.script,st),s=async(e,n=!1)=>pa.request(t.name,await o(),e,n),c=async()=>{let e=j.db.characters?.[M()];return await ei(await Ri(e&&i(e)))},l=e=>{a.setChar(Vi(e,j.db.characters?.[qe(e?.chaId)]))},u=e=>({...e??{},...e?.logCategory?{}:{logCategory:`other`,logSource:`plugin`},logPlugin:t.name}),d=Ci(),f=_t(),p=!1,m=new Set,h=new Set;return{risuFetch:(e,t)=>{console.error(`[DEPRECATION WARNING] risuFetch is deprecated and will be removed in future versions. Please use nativeFetch instead.`);for(let t of xa)if(e.toLowerCase().includes(t))throw Error(`Requests to ${t} are blocked for security reasons.`);let n=t?.headers||{};for(let e in n)Sa.includes(e.toLowerCase())&&console.warn(`Request contains potentially sensitive header '${e}'. handling of such headers may be changed to only work with nativeFetch.`);return vi(f,()=>a.risuFetch(e,u(t)))},nativeFetch:(e,t)=>{for(let t of xa)if(e.toLowerCase().includes(t))throw Error(`Requests to ${t} are blocked for security reasons.`);let n=t?.headers||{};for(let e in n)Sa.includes(e.toLowerCase())&&console.warn(`Request contains potentially sensitive header '${e}'. handling of such headers may be changed to use server-side approch with write-only api access in the future for better security.`);let r=d.active()>0;return vi(f,()=>a.nativeFetch(e,u(t))).then(Se).then(Ce).then(e=>d.track(e,r))},getChar:c,setChar:l,addProvider:(e,i,a)=>{if(n.closed)return;console.warn(`[WARN] addProvider is a powerful API that can potentially be unsafe if used incorrectly. addProvider's functionality might be limited or changed in future updates to ensure security. please use other APIs if possible.`);let o=r(R);o.push(e);let c=async(e,n)=>await s(`provider`,`periodically`)?(e.mode=`v3`,l(e,n)):{success:!1,content:`Provider permission denied for plugin '${t.name}'`},l=_i(i,d,f);L.providers.set(e,c),L.providerOptions.set(e,a??{}),R.set(o);let u={id:`pluginmodel:::${e}`,name:a?.model?.name??e,shortName:a?.model?.shortName??e,fullName:a?.model?.fullName??e,internalID:a?.model?.internalID??`pluginmodel:::${e}`,provider:Dt.AsIs,format:Et.Plugin,flags:a?.model?.flags??[Ot.hasFullSystemPrompt],parameters:a?.model?.parameters??[`temperature`,`top_p`,`frequency_penalty`,`presence_penalty`,`repetition_penalty`,`min_p`,`top_a`,`top_k`,`thinking_tokens`],tokenizer:a?.model?.tokenizer??kt.Unknown};vt.push(u),n.add(()=>{let t=L.providers.get(e);(t===c||t===void 0)&&(L.providers.delete(e),L.providerOptions.delete(e));let n=r(R),i=n.indexOf(e);i!==-1&&(n.splice(i,1),R.set(n));let a=vt.indexOf(u);a!==-1&&vt.splice(a,1)})},addTTSPreprocessor:async e=>{we(e),n.add(()=>ge(e))},addTTSPostprocessor:async e=>{fe(e),n.add(()=>de(e))},addRisuScriptHandler:(e,t)=>{n.closed||(a.addRisuScriptHandler(e,t),n.add(()=>a.removeRisuScriptHandler(e,t)))},removeRisuScriptHandler:a.removeRisuScriptHandler,addRisuReplacer:async(e,t)=>{await s(`replacer`,`periodically`)&&(n.closed||(a.addRisuReplacer(e,t),n.add(()=>a.removeRisuReplacer(e,t))))},removeRisuReplacer:a.removeRisuReplacer,addRisuChatListener:async(e,t)=>{await s(`replacer`,`periodically`)&&(n.closed||(a.addRisuChatListener(e,t),n.add(()=>a.removeRisuChatListener(e,t))))},removeRisuChatListener:a.removeRisuChatListener,setDatabaseLite:e=>{if(e&&Object.hasOwn(e,`plugins`)){let t={...e};return delete t.plugins,a.setDatabaseLite(t)}return a.setDatabaseLite(e)},setDatabase:a.setDatabase,loadPlugins:a.loadPlugins,readImage:a.readImage,readInlay:async e=>await s(`inlay`,`periodically`)?await Me(e):null,createInlay:async(e,t)=>{if(!await s(`inlay`,`periodically`))return null;let n=typeof e==`object`&&!!e&&!(e instanceof Uint8Array)&&!(e instanceof ArrayBuffer)&&!ArrayBuffer.isView(e)&&!(typeof Blob<`u`&&e instanceof Blob)&&`data`in e,r=n?e.data:e,i=(n?e.name:void 0)??t?.name,a=(n?e.ext:void 0)??t?.ext,o,c;if(r instanceof Uint8Array)o=r;else if(r instanceof ArrayBuffer)o=new Uint8Array(r);else if(ArrayBuffer.isView(r))o=new Uint8Array(r.buffer,r.byteOffset,r.byteLength);else if(typeof Blob<`u`&&r instanceof Blob)o=new Uint8Array(await r.arrayBuffer()),r.type&&r.type.includes(`/`)&&(c=r.type.split(`/`)[1]?.split(`;`)[0]?.toLowerCase());else if(typeof r==`string`){let e=/^data:([^;,]+);base64,(.*)$/i.exec(r),t=e?e[2]:r;e?.[1]?.includes(`/`)&&(c=e[1].split(`/`)[1]?.toLowerCase());let n=atob(t);o=new Uint8Array(n.length);for(let e=0;e<n.length;e++)o[e]=n.charCodeAt(e)}else throw Error(`createInlay: unsupported data type`);c===`jpeg`&&(c=`jpg`);let l=(a?.replace(/^\./,``)||c||`png`).toLowerCase(),u=i&&i.includes(`.`)?i:`${i||`inlay`}.${l}`;return await Ne({name:u,data:o})},saveAsset:a.saveAsset,getDatabase:async(e=`all`)=>{if(!await s(`db`,`periodically`))return null;let n=j.db,r={};for(let t of $)(e===`all`||e.includes(t))&&(r[t]=i(n[t]));return await Ui(r),await ti(r),`pluginCustomStorage`in r&&(Yi(t)?r[Ki]=await nn():wa.has(t.name)||(wa.add(t.name),console.warn(`[RisuAI Plugin: ${t.name}] getDatabase() returns an empty pluginCustomStorage on PocketRisu. Read other plugins' values with pluginStorage.getItem(key), or allow full storage access for this plugin in Settings > Plugins. See docs/en/plugin-storage.md.`))),r},installPlugin:Va,changeColorScheme:e=>{ut(e)},setColorScheme:e=>{for(let t of[`bgcolor`,`darkbg`,`borderc`,`selected`,`draculared`,`textcolor`,`textcolor2`,`darkBorderc`,`darkbutton`,`type`])if(typeof e[t]!=`string`)throw Error(`Invalid color scheme: missing or invalid '${t}'`);if(e.type!==`light`&&e.type!==`dark`)throw Error(`Invalid color scheme type: must be "light" or "dark"`);let t=j.db;t.colorSchemeName=`custom`,t.colorScheme=e,ft()},getColorScheme:()=>{let e=j.db;return{name:e.colorSchemeName,scheme:i(e.colorScheme)}},changeTextTheme:e=>{if(![`standard`,`highcontrast`].includes(e))throw Error(`Invalid text theme: ${e}`);let t=j.db;t.textTheme=e,lt()},setCustomTextTheme:e=>{for(let t of[`FontColorStandard`,`FontColorBold`,`FontColorItalic`,`FontColorItalicBold`,`FontColorQuote1`,`FontColorQuote2`])if(typeof e[t]!=`string`)throw Error(`Invalid text theme: missing or invalid '${t}'`);let t=j.db;t.textTheme=`custom`,t.customTextTheme=e,lt()},getTextTheme:()=>{let e=j.db;return{name:e.textTheme,customTheme:i(e.customTextTheme)}},getArg:a.getArg,setArg:a.setArg,getArgument:async e=>{let n=P();for(let r of n.plugins)if(r.name===t.name)return r.realArg[e]},setArgument:async(e,n)=>{let r=P();for(let i of r.plugins)i.name===t.name&&(i.realArg[e]=n)},getCharacterFromIndex:async e=>{let t=j.db,n=Object.keys(t.characters)[e];return n?await ei(await Ri(i(t.characters[n]))):null},setCharacterToIndex:(e,t)=>{let n=j.db,r=Object.keys(n.characters)[e];r&&li(Number(r),Vi(t,n.characters[r]))},getChatFromIndex:async(e,t)=>{let n=j.db,r=Object.keys(n.characters)[e];if(r){let e=n.characters[r].chats?.[t];if(e)return e._placeholder?e.id?await ni(n.characters[r].chaId,t,i(e)):null:i(e)}return null},parseRisuChat:async(e,t)=>{let n=j.db.characters[M()];if(!n)throw Error(`No character selected`);let r=n.chats?.[We(n)];if(!r)throw Error(`No active chat found`);let i=t?.messageIndex??-1;if(!Number.isInteger(i)||i<-1||i>=r.message.length)throw Error(`Invalid messageIndex: ${i}`);let a=t?.role,o={...a?{chatRole:a}:{},...t?.cbsConditions??{}},s=ke(e??``,{chara:n,chatID:i,role:a,runVar:t?.runVar,rmVar:t?.rmVar,tokenizeAccurate:t?.tokenizeAccurate,cbsConditions:o});return t?.processRegex?(await De(n,s,`editprocess`,i,o)).data:s},setChatToIndex:async(e,t,n)=>{let r=j.db,i=Object.keys(r.characters)[e];i&&await gi(Number(i),t,n)},getCurrentCharacterIndex:()=>M(),getCurrentChatIndex:()=>{let e=j.db,t=M(),n=We(e.characters?.[t]);return typeof n==`number`?n:-1},getDeactivatedCharacterIds:async()=>await s(`db`,`periodically`)?(j.db.nodeOnlyArchivedCharacters??[]).filter(e=>e?.chaId&&!e.trashedAt).map(e=>e.chaId):null,getCurrentLorebookEntries:()=>{let e=M(),t=j.db.characters[e];if(!t)return[];let n=We(t),r=t.globalLore??[],a=t.chats?.[n]?.localLore??[],o=Ke(e,()=>ve(),n);return i(r.concat(a).concat(o))},getCharacter:c,setCharacter:l,showContainer:(n=`fullscreen`)=>{let r=In(e);switch(e.style.display=`block`,n){case`fullscreen`:e.parentElement!==document.body&&document.body.appendChild(e),e.style.position=`fixed`,e.style.top=`0`,e.style.left=`0`,e.style.width=`100%`,e.style.height=`100%`,e.style.border=`none`,Ln(e,r),Hn(e,()=>Da.schedule(t.name)),Da.cancel(t.name),va(),ga(e);break;default:return}},hideContainer:()=>{Bn(e)},getRootDocument:async()=>await s(`mainDom`)?new ea(document,t.name):null,registerSetting:(e,r,i=``,a=`none`,o)=>{if(a!==`html`&&a!==`img`&&a!==`none`)throw Error(`iconType must be 'html', 'img' or 'none'`);if(typeof e!=`string`||e.trim()===``)throw Error(`name must be a non-empty string`);if(n.closed)return null;let s=o||N(),c={id:s,name:e,icon:i,iconType:a,callback:()=>{try{let e=r();e&&typeof e.then==`function`&&Promise.resolve(e).catch(e=>{console.error(`[RisuAI Plugin: ${t.name}] Setting menu callback failed:`,e)})}catch(e){console.error(`[RisuAI Plugin: ${t.name}] Setting menu callback threw:`,e)}},pluginName:t.name},l=k.findIndex(e=>e.id===s);return l===-1?k.push(c):k[l]=c,m.has(s)||(m.add(s),n.add(ia(s,k))),{id:s}},registerBodyIntercepter:async e=>{if(await s(`replacer`)===!1||n.closed)return null;let t=N();return ce.push({id:t,callback:e}),n.add(()=>{let e=ce.findIndex(e=>e.id===t);e!==-1&&ce.splice(e,1)}),{id:t}},unregisterBodyIntercepter:e=>{let t=ce.findIndex(t=>t.id===e);t!==-1&&ce.splice(t,1)},registerButton:(e,r)=>{if(n.closed)return null;let{name:i,icon:a,iconType:o,location:s,id:c}=e;if(s||=`action`,o!==`html`&&o!==`img`&&o!==`none`)throw Error(`iconType must be 'html', 'img' or 'none'`);if(typeof i!=`string`||i.trim()===``)throw Error(`name must be a non-empty string`);if(typeof a!=`string`)throw Error(`icon must be a string`);let l=c||N(),u={name:i,icon:a,iconType:o,callback:()=>{try{let e=r();e&&typeof e.then==`function`&&Promise.resolve(e).catch(e=>{console.error(`[RisuAI Plugin: ${t.name}] Button callback failed:`,e)})}catch(e){console.error(`[RisuAI Plugin: ${t.name}] Button callback threw:`,e)}},id:l,pluginName:t.name},d=[D,ne,re];for(let e of d){let t=e.findIndex(e=>e.id===l);if(t!==-1)return e[t]=u,h.has(l)||(h.add(l),n.add(ia(l,e))),{id:l}}switch(s){case`action`:D.push(u),h.has(u.id)||(h.add(u.id),n.add(ia(u.id,D)));break;case`hamburger`:ne.push(u),h.has(u.id)||(h.add(u.id),n.add(ia(u.id,ne)));break;case`chat`:re.push(u),h.has(u.id)||(h.add(u.id),n.add(ia(u.id,re)));break;default:throw Error(`Invalid location for button`)}return{id:l}},setChatPanel:(e,r={})=>{if(n.closed)return null;let i=r.id||`${t.name}:default`;if(e===null||e===``)return aa(i),{id:i};if(typeof e!=`string`)throw Error(`content must be a string or null`);let a={id:i,pluginName:t.name,html:_e.sanitize(e),className:typeof r.className==`string`?_e.sanitize(r.className,{ALLOWED_TAGS:[],ALLOWED_ATTR:[]}):void 0},o=O.findIndex(e=>e.id===i);return o===-1?O.push(a):O[o]=a,p||(p=!0,n.add(()=>oa(t.name))),{id:i}},registerMCP:Ee,unregisterMCP:be,unregisterUIPart:e=>{let t=t=>{let n=t.findIndex(t=>t.id===e);n!==-1&&t.splice(n,1)};t(k),t(D),t(ne),t(re),aa(e)},log:e=>{},createMutationObserver(e){let r=new ra(e,t.name);return n.add(()=>{r.disconnect()}),r},onUnload:e=>{n.closed||n.add(e)},getFetchLogs:async()=>await s(`fetchLogs`)?(await Ct()).map(e=>({url:wi(e.url),body:e.requestBody??``,status:e.status,response:e.responseBody,timestamp:e.timestamp})):null,alert:e=>tt(e),alertConfirm:e=>$e(e),alertError:e=>F(e),getRuntimeInfo:()=>({apiVersion:`3.0`,platform:`web`,saveMethod:Ie.isAccount?`account`:`local`}),getLocalPluginStorage:()=>new Bt(t.name),checkCharOrder:wt,requestPluginPermission:e=>s(e===`createInlay`?`inlay`:e),_getOldKeys:()=>Object.keys(a),_getPropertiesForInitialization:()=>{let e={apiVersion:`3.0`,apiVersionCompatibleWith:[`3.0`]};return e.list=Object.keys(e),e},_getPluginStorage:async e=>await Qt(e)??null,_setPluginStorage:async(e,n)=>{try{await Kt(e,n)}catch(n){return console.error(`[RisuAI Plugin: ${t.name}] pluginStorage.setItem("${e}") failed`,n),!1}Ft(`save`,e,t.name)},_removePluginStorage:async e=>{await Zt(e),Pt(`save`,e)},_clearPluginStorage:async()=>{await en(),It(`save`)},_keyPluginStorage:$t,_keysPluginStorage:Wt,_lengthPluginStorage:tn,_getSafeLocalStorage:a.safeLocalStorage.getItem,_setSafeLocalStorage:(e,n)=>{a.safeLocalStorage.setItem(e,n),Ft(`local`,e,t.name)},_removeSafeLocalStorage:e=>{a.safeLocalStorage.removeItem(e),Pt(`local`,e)},_clearSafeLocalStorage:()=>{a.safeLocalStorage.clear(),It(`local`)},_keySafeLocalStorage:e=>a.safeLocalStorage.key(e),_keysSafeLocalStorage:a.safeLocalStorage.keys,_lengthSafeLocalStorage:()=>a.safeLocalStorage.length,searchTranslationCache:async e=>xe(e),getTranslationCache:async e=>Te(e),_getAliases:()=>({pluginStorage:{getItem:`_getPluginStorage`,setItem:`_setPluginStorage`,removeItem:`_removePluginStorage`,clear:`_clearPluginStorage`,key:`_keyPluginStorage`,keys:`_keysPluginStorage`,length:`_lengthPluginStorage`},safeLocalStorage:{getItem:`_getSafeLocalStorage`,setItem:`_setSafeLocalStorage`,removeItem:`_removeSafeLocalStorage`,clear:`_clearSafeLocalStorage`,key:`_keySafeLocalStorage`,keys:`_keysSafeLocalStorage`,length:`_lengthSafeLocalStorage`}}),runLLMModel:async e=>pe({formated:e.messages,bias:{},staticModel:e.staticModel,blockPlugins:!e.allowPlugins},e.mode,e.abortSignal??null),sendChat:async e=>{if(!await s(`sendChat`))return!1;if(typeof e!=`string`)throw Error(`Message must be a string`);let t=r(A),n=j.db.characters[t];if(!n)throw Error(`No character selected`);let i=n.chats[n.chatPage];if(!i)throw Error(`No active chat found`);let a=Be(i.id);if(Ue(a))throw Error(`A chat is already in progress`);let o=Ht(i,`model`);if(o&&dt(o).id.startsWith(`pluginmodel:::`))throw Error(`Sending chat with plugin-based model is currently blocked`);e&&i.message.push({role:`user`,data:e,time:Date.now()});let c=new AbortController;Re(a,c);try{await le(-1,{signal:c.signal,target:{chaId:n.chaId,chatId:i.id},targetIndex:{charIndex:t,chatIndex:n.chatPage},toggles:ye()})}finally{ze(a,{controller:c})}return!0},addPluginChannelListener:(e,r)=>{Qi.set(t.name+e,r),n.add(()=>{Qi.delete(t.name+e)})},postPluginChannelMessage:(e,n,r)=>{let i=t.name,a=j.db.plugins.find(t=>t.name===e);if(!a){console.warn(`[RisuAI Plugin: ${i}] Attempted to send message to non-existent plugin '${e}' on channel '${n}'.`);return}if(!a.allowedIPC?.includes(i)){console.warn(`[RisuAI Plugin: ${i}] Attempted to send message to plugin '${e}' but receiver plugin does not allow IPC communication from this plugin. declare //@allowed-ipc ${i} in the reciver plugin script to allow IPC communication.`);return}if(!t.allowedIPC?.includes(a.name)){console.warn(`[RisuAI Plugin: ${i}] Attempted to send message to plugin '${e}' but the sender plugin does not allow IPC communication to this plugin. declare //@allowed-ipc ${a.name} in the sender plugin script to allow IPC communication.`);return}let o=Qi.get(e+n);o&&o(r,{sender:i,channel:n})},saveSecretHeader:async(e,n)=>{console.warn(`[RisuAI Plugin: ${t.name}] saveServerSecret is not implemented yet. This API is intended for securely storing sensitive information like API keys with write-only access for plugins. Please avoid using this API until it is implemented.`)},downloadFile:async(e,t,n)=>{let r=((typeof e==`string`?e.trim():``).replace(/[\r\n\0\\/]+/g,`_`).replace(/^\.+$/,``)||`download`).slice(0,180);if(t instanceof Blob)await I(r,t);else if(typeof t==`string`)await I(r,new Blob([t],{type:n||`text/plain;charset=utf-8`}));else if(t instanceof ArrayBuffer)await I(r,new Blob([t],{type:n||`application/octet-stream`}));else if(ArrayBuffer.isView(t)){let e=new Uint8Array(new Uint8Array(t.buffer,t.byteOffset,t.byteLength));await I(r,new Blob([e],{type:n||`application/octet-stream`}))}else throw Error(`Invalid data for downloadFile`);return!0}}},Y=[],wa=new Set,X=0;async function Ta(e){let t=++X;if(await Promise.all([...sa.values(),...[...Y].map(e=>ca(e.name))]),t!==X)return;for(let e of J)e.eventTarget.removeEventListener(e.type,e.listener,e.options);J.length=0;let n=gt();if(n&&e.length>1){for(let n=0;n<e.length;n+=3){if(t!==X)return;let r=e.slice(n,n+3);await Promise.all(r.map(async e=>{try{await Oa(e)}catch(t){console.error(`[plugin] failed to start`,e.name,t)}}))}return}let r=performance.now(),i=0;for(let a of e){let e=(a.script?.length??0)*2;if(!n&&i&&(i+e>2097152||performance.now()-r>=8)&&(await nt(),r=performance.now(),i=0),t!==X)return;i+=e;try{await Oa(a)}catch(e){console.error(`[plugin] failed to start`,a.name,e)}}}async function Ea(e){let t=X;await ca(e.name),t===X&&await Oa(e)}var Da=Ti({live:()=>[...r(Ve).values()].some(e=>e.kind===`live`),busy:e=>Y.find(t=>t.name===e)?.host?.busy()??!1,restart:async e=>{let t=j.db.plugins?.find(t=>t.name===e);t&&t.enabled!==!1&&Y.some(t=>t.name===e)&&(console.warn(`[RisuAI Plugin: ${e}] Restarting after the back key hid its screen.`),await Ea(t))}});async function Oa(e){if(Y.find(t=>t.name===e.name))return;let t=er(e.name,String(e.version??`3.0`),(e.script?.length??0)*2),n=document.createElement(`iframe`);n.style.display=`none`,document.body.appendChild(n);let r=new Oe,i=new ur(Ca(n,{...e},r),e.name);Y.push({name:e.name,lifetime:r,host:i});try{if(i.run(n,e.script),gt()&&await new Promise(e=>{let t=()=>{clearTimeout(r),n.removeEventListener(`load`,t),e()},r=setTimeout(t,1200);n.addEventListener(`load`,t)}),r.closed)return;H(e.name,t)}catch(n){throw H(e.name,t,n),r.closed||await ca(e.name),n}}function ka(e){let t=0;for(let n of J)n.pluginName===e&&t++;let n=Y.find(t=>t.name===e)?.host?.getRuntimeStats();return{listeners:t,liveInstances:n?.liveInstances??0,pendingCallbacks:n?.pendingCallbacks??0,callsInFlight:n?.callsInFlight??0,activeStreams:n?.activeStreams??0}}globalThis.__debugV3Plugin=(e,t=``)=>{if(e instanceof Function&&(e=`(${e.toString()})()`),t===``)return Y[0].host.executeInIframe(e);let n=Y.find(e=>e.name===t);if(!n)throw Error(`Plugin ${t} not found.`);return n.host.executeInIframe(e)},a();async function Aa(e){let{transform:t}=await o(async()=>{let{transform:e}=await import(`./esm-ChfxKITG.js`);return{transform:e}},__vite__mapDeps([21,5]));return t(e,{transforms:[`typescript`]}).code}var ja=e=>e?.logCategory?e:{...e,logCategory:`other`,logSource:`plugin`},Z=n({progress:null,report:null});async function Ma(e,t){if(Z.progress)return;Z.report=null;let n=new Set,i=!1;try{let a=await _n(e,{confirm:t,progress:e=>{Z.progress=e},async prepare({target:e},t){let n,r=``,i=await Pa(t,{isUpdate:!0,originalPluginName:e.name,isTypescript:/\.ts$/i.test(new URL(e.updateURL).pathname),prepareUpdate:e=>{n=e},onError:e=>{r=e}});if(r)throw Error(r);if(i!==`skipped`){if(!n||i!==!0)throw Error(`Plugin validation failed`);return n}},commit(e,t){let r=P().plugins??[],a=r.find(t=>t.name===e.name);return bn(r,e,t)?(t.enabled&&(n.add(t.name),(a?.version!==`3.0`||t.version!==`3.0`)&&(i=!0)),!0):!1},async activate(e){if(Xe(P()),yt(),!n.size||r(te))return;let t=()=>{e.deferred=!0,Q().catch(e=>console.error(`Deferred plugin reload failed`,e))};if(Ra())return t();if(i)try{await Q()}catch{e.reloadFailed.push(...n)}else for(let r of n){if(Ra())return t();let n=P().plugins?.find(e=>e.name===r);if(n?.enabled&&n.version===`3.0`)try{await Ea(n)}catch{e.reloadFailed.push(r)}}}});return a.cancelled||(Z.report=a),a}finally{Z.progress=null}}async function Na(e){let t=await Ma([e],async()=>!0);return t?.failed.length&&F(`Plugin update failed (${e.name})\n${t.failed[0].reason}`),t?.updated.includes(e.name)??!1}async function Pa(e=null,t={}){try{let n=``,r=P(),i=t.isUpdate||!1,a=t.originalPluginName||``,o=t.isTypescript||!1;if(e)n=e;else{let e=await rt([`js`,`ts`]);if(!e||e.length===0)return;await Fa(e);return}let s=n.replace(/\r\n?/g,`
`).split(`
`),c=``;for(let e of s)if(e.startsWith(`//@name`)){c=e.slice(7).trim();break}let l=e=>{if(t.onError)return t.onError(e);t.isHotReload?console.error(`Hot-reload plugin "${c}" error: ${e}`):F(e)},u,d={},f={},p={},m=[],h=``,g=``,_=`2.0`,v=[],b=[];for(let e of s){if(e.startsWith(`//@name`)){let t=e.slice(7).trim();if(t===``){l(`plugin name must be longer than 0, did you put it correctly?`);return}c=t}if(e.startsWith(`//@api`)){let t=e.slice(6).trim().split(/\s+/).filter(Boolean);v.push(...t);let n=[`2.0`,`2.1`,`3.0`];for(let e of t)if(n.includes(e)){_=e;break}else console.warn(`Plugin API version "${e}" is not supported.`)}if(e.startsWith(`//@display-name`)){let t=e.slice(16).trim();if(t===``){l(`plugin display name must be longer than 0, did you put it correctly?`);return}u=t}if(e.startsWith(`//@link`)){let t=(e.split(/\s+/)[1]??``).trim();if(!t||t===``){l(`plugin link is empty, did you put it correctly?`);return}if(!t.startsWith(`https`)){l(`plugin link must start with https, did you check it?`);return}let n=e.split(` `).slice(2).join(` `).trim();n===``?m.push({link:t,hoverText:void 0}):m.push({link:t,hoverText:n||void 0})}if(e.startsWith(`//@risu-arg`)||e.startsWith(`//@arg`)){let t=e.trim().split(` `);if(t.length<3){l(`plugin argument is incorrect, did you put space in argument name?`);return}let n=t[1];if(t[2]!==`int`&&t[2]!==`string`){l(`plugin argument type is "${t[2]}", which is an unknown type.`);return}if(t[2]===`int`?(d[n]=`int`,f[n]=0):t[2]===`string`&&(d[n]=`string`,f[n]=``),t.length>3){let e={},r=t.slice(3).join(` `).replace(/{{(.+?)(::?(.+?))?}}/g,(t,n,r,i)=>(e[n]=i||`1`,``)).trim();r&&(e.description=r),p[n]=e}}if(e.startsWith(`//@update-url`)){h=e.trim().split(/\s+/)[1];try{if(new URL(h).protocol!==`https:`){l(`plugin update URL must start with https, did you put it correctly?`);return}}catch{l(`plugin update URL is not a valid URL, did you put it correctly?`);return}}if(e.startsWith(`//@version`)){g=e.slice(10).trim();let t=n.indexOf(`//@version`);if(new TextEncoder().encode(n.slice(0,t)+e).length>500){l(`plugin version declaration must be within the first 512 Bytes of the file for proper parsing. move //@version line to the top of the file.`);return}}if(e.startsWith(`//@allowed-ipc`)){let t=e.trim().split(` `);if(t.length<2){l(`plugin allowed IPC declaration is incorrect, did you put space after //@allowed-ipc?`);return}let n=t.slice(1);b.push(...n)}}if(c.length===0){l(`plugin name not found, did you put it correctly?`);return}if(h&&g.length===0){l(`plugin version not found, did you put it correctly? It is required when update URL is provided.`);return}if(g&&dn(g,`0.0.1`)===-1){l(`plugin version must be at least 0.0.1`);return}if(o)try{n=await Aa(n)}catch(e){l(`Failed to transpile TypeScript code: `+(e instanceof Error?e.message:String(e)));return}if(v.length>0&&!v.some(e=>[`2.0`,`2.1`,`3.0`].includes(e))){l(`Unsupported plugin API version (${v.join(`, `)}). Supported versions: 3.0, 2.1, 2.0.`);return}let x=`2.1`;if(_===`2.1`){if(!j.db.allowV21Plugin){l(`This plugin requires API version 2.1. Enable "Allow API 2.1 plugins" in Plugin settings, or update the plugin to API 3.0.`);return}let e=await Tn(n);if(!e.isSafe){for(se.errors=e.errors,se.open=!0;se.open;)await ot(100);if(se.errors.length>0)return`skipped`}x=`2.1`}else if(_===`2.0`){if(!j.db.allowV2Plugin){l(`This plugin has no //@api header or specifies API version 2.0. Enable "Allow API 2.0 plugins" in Plugin settings, or update the plugin to API 3.0.`);return}x=2}else _===`3.0`&&(x=`3.0`);if(x!==`3.0`&&t.isHotReload){l(`Only API version 3.0 plugins can be hot-reloaded.`);return}let S={name:c,script:n,realArg:f,arguments:d,displayName:u,version:x,customLink:m,argMeta:p,versionOfPlugin:g,updateURL:h,allowedIPC:b,enabled:!0};if(t.prepareUpdate){if(a!==S.name){l(`Plugin name changed during update`);return}return t.prepareUpdate(S),!0}r.plugins??=[];let C=r.plugins.findIndex(e=>e.name===S.name),w=C===-1?void 0:r.plugins[C];if(a&&a!==S.name){l(`When updating plugin "${a}", the plugin name cannot be changed to "${S.name}". Please keep the original name to update.`);return}return!i&&C!==-1&&!await $e(y.duplicatePluginFoundUpdateIt)?`skipped`:(C===-1?(!i||t.isHotReload)&&r.plugins.push(S):(yn(w,S,i),r.plugins[C]=S),t.isHotReload&&!ie.includes(S.name)&&ie.push(S.name),Xe(r),yt(),i&&w?.version===`3.0`&&x===`3.0`?await Ea(S):Q(),!0)}catch(e){console.error(e);let n=e instanceof Error?e.message:String(e);t.onError?t.onError(n||y.errors.noData):F(n?`${y.errors.noData}\n${n}`:y.errors.noData)}}async function Fa(e){return he(e,async e=>{let t=await Pa(Buffer.from(e.data).toString(`utf-8`).replace(/^﻿/gm,``),{isTypescript:e.name.endsWith(`.ts`)});return t===`skipped`?`skipped`:t===!0})}var Ia=!1,La=null;function Ra(){for(let e of r(Ve).values())if(e.kind===`live`)return!0;return!1}async function Q(){if(Ra())return La||=(Qe(y.errors.pluginReloadAfterGeneration),new Promise(e=>{let t=null;t=Ve.subscribe(oe(`plugin-reload-after-generation`,()=>{Ra()||(queueMicrotask(()=>t?.()),La=null,Q().finally(e))}))})),La;let e=P(),t=e.plugins.filter(t=>t.enabled&&(t.version===`3.0`||t.version===`2.1`||t.version===2&&e.allowV2Plugin)).map(e=>({...e,arguments:e.arguments?{...e.arguments}:e.arguments,realArg:e.realArg?{...e.realArg}:e.realArg})),n=t.filter(e=>e.version===2||e.version===`2.1`),r=t.filter(e=>e.version===`3.0`);if(t.length===0){Ia=!1,await Ba([]),await Ta([]);return}let i=!0;try{await Xt(),n.length>0&&await Gt()}catch(e){i=!1,console.error(`[pluginStorage] init failed`,e)}i||n.length===0?(Ia=!1,await Ba(n)):(Ia||(Ia=!0,F(y.pluginStorageV2PreloadFailed)),await Ba([])),await Ta(r)}var $=[`characters`,`modules`,`enabledModules`,`moduleIntergration`,`pluginV2`,`personas`,`plugins`,`pluginCustomStorage`,`temperature`,`maxContext`,`maxResponse`,`frequencyPenalty`,`PresensePenalty`,`theme`,`textTheme`,`lineHeight`,`seperateModelsForAxModels`,`seperateModels`,`customCSS`,`guiHTML`,`colorSchemeName`,`selectedPersona`,`characterOrder`],za=()=>({risuFetch:(e,t)=>bt(e,ja(t)),nativeFetch:(e,t)=>mt(e,ja(t)),getArg:e=>{let t=P(),[n,r]=e.split(`::`);for(let e of t.plugins)if(e.name===n)return e.realArg[r]},getChar:()=>zi(Ze(M(),{snapshot:!0})),setChar:e=>{let t=P(),n=qe(e?.chaId),r=t.characters[n],i=Vi(e,r),a=si(i,r);t.characters[n]=i,Xe(t),ci(t.characters[n]?.chaId??r?.chaId,a)},addProvider:(e,t,n)=>{let i=r(R);i.push(e),L.providers.set(e,t),L.providerOptions.set(e,n??{}),R.set(i)},addRisuScriptHandler:(e,t)=>{if(L[`edit`+e])L[`edit`+e].add(t);else throw`script handler named ${e} not found`},removeRisuScriptHandler:(e,t)=>{if(L[`edit`+e])L[`edit`+e].delete(t);else throw`script handler named ${e} not found`},addRisuReplacer:(e,t)=>{if(L[`replacer`+e])L[`replacer`+e].add(t);else throw`replacer handler named ${e} not found`},removeRisuReplacer:(e,t)=>{if(L[`replacer`+e])L[`replacer`+e].delete(t);else throw`replacer handler named ${e} not found`},addRisuChatListener:(e,t)=>{if(e===`output`)L.chatOutput.add(t);else throw`chat listener mode ${e} not found`},removeRisuChatListener:(e,t)=>{if(e===`output`)L.chatOutput.delete(t);else throw`chat listener mode ${e} not found`},onUnload:e=>{L.unload.add(e)},setArg:(e,t)=>{let n=P(),[r,i]=e.split(`::`);for(let e of n.plugins)e.name===r&&(e.realArg[i]=t)},safeGlobalThis:{},getSafeGlobalThis:()=>{if(Object.keys(globalThis.__pluginApis__.safeGlobalThis).length>0)return globalThis.__pluginApis__.safeGlobalThis;let e=Object.keys(globalThis),t={},n=[`console`,`TextEncoder`,`TextDecoder`,`URL`,`URLSearchParams`,`Blob`,`File`];for(let r of e)n.includes(r)&&(t[r]=globalThis[r]);return t.showDirectoryPicker=window.showDirectoryPicker,t.showSaveFilePicker=async e=>{let t=e?.suggestedName&&e.suggestedName.trim()||`download`,n=(e?.types?.[0]?.accept?Object.keys(e.types[0].accept)[0]:void 0)||`application/octet-stream`;return{kind:`file`,name:t,async createWritable(){let e=[],r=!1;return{async write(t){if(r)throw TypeError(`Writable stream is closed`);t&&typeof t==`object`&&`type`in t?t.type===`write`&&`data`in t&&e.push(t.data):e.push(t)},async close(){if(r)return;r=!0;let i=((typeof t==`string`?t.trim():``).replace(/[\r\n\0\\/]+/g,`_`).replace(/^\.+$/,``)||`download`).slice(0,180);await I(i,new Blob(e,{type:n}))},async abort(){r=!0,e.length=0}}}}},t.downloadFile=(e,t,n)=>globalThis.__pluginApis__.downloadFile(e,t,n),t.DBState={db:xt(globalThis.__pluginApis__.getDatabase)},t.setInterval=(...e)=>globalThis.setInterval(...e),t.setTimeout=(...e)=>globalThis.setTimeout(...e),t.clearInterval=(...e)=>globalThis.clearInterval(...e),t.clearTimeout=(...e)=>globalThis.clearTimeout(...e),t.alert=globalThis.alert,t.confirm=globalThis.confirm,t.prompt=globalThis.prompt,t.innerWidth=window.innerWidth,t.innerHeight=window.innerHeight,t.getComputedStyle=window.getComputedStyle,t.navigator=window.navigator,t.localStorage=globalThis.__pluginApis__.safeLocalStorage,t.indexedDB=globalThis.__pluginApis__.safeIdbFactory,t.__pluginApis__=globalThis.__pluginApis__,t.Object=Object,t.Array=Array,t.String=String,t.Number=Number,t.Boolean=Boolean,t.Math=Math,t.Date=Date,t.RegExp=RegExp,t.Error=Error,t.Function=globalThis.__pluginApis__.SafeFunction,t.document=globalThis.__pluginApis__.safeDocument,t.addEventListener=(...e)=>{window.addEventListener(...e)},t.removeEventListener=(...e)=>{window.removeEventListener(...e)},t},safeLocalStorage:new Rt,safeIdbFactory:zt,safeDocument:Vt,alertStore:{set:e=>{}},apiVersion:`2.1`,apiVersionCompatibleWith:[`2.0`,`2.1`],getDatabase:()=>{let e=j?.db;return e?new Proxy(e,{get(e,t){return t===`pluginCustomStorage`?qi():typeof t==`string`&&$.includes(t)?(t===`characters`&&U(),e[t]):qt(t.toString())??void 0},set(e,t,n){if(typeof t==`string`&&Xi(t,n))return!0;if(typeof t==`string`&&$.includes(t)){let r=t===`characters`?ui(n):null;return e[t]=Gi(t,n,e),r?.(),!0}return z(t.toString(),n),!0},ownKeys(e){let t=Reflect.ownKeys(e).filter(e=>typeof e==`string`&&$.includes(e));return t.push(...Wt()),t},deleteProperty(e,t){return!1},getPrototypeOf(e){return Reflect.getPrototypeOf(e)}}):{}},pluginStorage:{getItem:e=>qt(e)||null,setItem:(e,t)=>{z(e,t)},removeItem:e=>{Jt(e)},clear:()=>{Yt()},key:e=>$t(e),keys:()=>Wt(),length:()=>tn()},setDatabaseLite:e=>{let t=P(),n=null;for(let r of Object.keys(e))Xi(r,e[r])||($.includes(r)?(r===`characters`&&(n=ui(e[r])),t[r]=Gi(r,e[r],t)):z(r,e[r]));j.db=t,n?.()},setDatabase:async e=>{let t=P(),n=null;for(let r of Object.keys(e))r===`plugins`?(console.warn(`[WARN] Plugin attempted to access plugin directly. this would be blocked in future versions. Instead, use the provided APIs to manage plugins. Attempting to handle plugin installation via plugin for new plugins in the provided database object.`),await Zi(e.plugins,Va,{get:()=>t.plugins??[],set:e=>{t.plugins=e}})):Xi(r,e[r])||($.includes(r)?(r===`characters`&&(n=ui(e[r])),t[r]=Gi(r,e[r],t)):z(r,e[r]));ct(t),n?.()},SafeFunction:new Proxy(Function,{construct(e,t){return function(){return globalThis.__pluginApis__.getSafeGlobalThis()}},apply(e,t,n){return function(){return globalThis.__pluginApis__.getSafeGlobalThis()}}}),loadPlugins:Q,readImage:e=>{if(e.startsWith(`assets/`)&&(e=e.slice(7)),e.includes(`/`)||e.includes(`\\`))throw Error(`readImage path cannot contain '/' or '\\' for security reasons, except assets/ prefix.`);return it(`assets/`+e)},saveAsset:e=>at(e),downloadFile:async(e,t,n)=>{let r=((typeof e==`string`?e.trim():``).replace(/[\r\n\0\\/]+/g,`_`).replace(/^\.+$/,``)||`download`).slice(0,180);if(t instanceof Blob)await I(r,t);else if(typeof t==`string`)await I(r,new Blob([t],{type:n||`text/plain;charset=utf-8`}));else if(t instanceof ArrayBuffer)await I(r,new Blob([t],{type:n||`application/octet-stream`}));else if(ArrayBuffer.isView(t)){let e=new Uint8Array(new Uint8Array(t.buffer,t.byteOffset,t.byteLength));await I(r,new Blob([e],{type:n||`application/octet-stream`}))}else throw Error(`Invalid data for downloadFile`);return!0}});async function Ba(e){if(L.loaded){for(let e of L.unload)await e();L.providers.clear(),L.editdisplay.clear(),L.editoutput.clear(),L.editprocess.clear(),L.editinput.clear(),L.chatOutput.clear()}L.loaded=!0,globalThis.__pluginApis__=za();for(let t of e){gt()&&await new Promise(e=>setTimeout(e,16));let e=``,n=t.version||2,r=e=>(window.trustedTypes??{createPolicy:(e,t)=>t}).createPolicy(`plugin-policy`,{createScript:t=>`(async () => {
                        const risuFetch = globalThis.__pluginApis__.risuFetch
                        const nativeFetch = globalThis.__pluginApis__.nativeFetch
                        const getArg = globalThis.__pluginApis__.getArg
                        const printLog = globalThis.__pluginApis__.printLog
                        const getChar = globalThis.__pluginApis__.getChar
                        const setChar = globalThis.__pluginApis__.setChar
                        const addProvider = globalThis.__pluginApis__.addProvider
                        const addRisuScriptHandler = globalThis.__pluginApis__.addRisuScriptHandler
                        const removeRisuScriptHandler = globalThis.__pluginApis__.removeRisuScriptHandler
                        const addRisuReplacer = globalThis.__pluginApis__.addRisuReplacer
                        const removeRisuReplacer = globalThis.__pluginApis__.removeRisuReplacer
                        const onUnload = globalThis.__pluginApis__.onUnload
                        const setArg = globalThis.__pluginApis__.setArg
                        const saveAsset = globalThis.__pluginApis__.saveAsset
                        const readImage = globalThis.__pluginApis__.readImage
                        ${n===`2.1`?`
                            const safeGlobalThis = globalThis.__pluginApis__.getSafeGlobalThis()
                            const Risuai = globalThis.__pluginApis__
                            const safeLocalStorage = globalThis.__pluginApis__.safeLocalStorage
                            const safeIdbFactory = globalThis.__pluginApis__.safeIdbFactory
                            const alertStore = globalThis.__pluginApis__.alertStore
                            const safeDocument = globalThis.__pluginApis__.safeDocument
                            const getDatabase = globalThis.__pluginApis__.getDatabase
                            const setDatabaseLite = globalThis.__pluginApis__.setDatabaseLite
                            const setDatabase = globalThis.__pluginApis__.setDatabase
                            const loadPlugins = globalThis.__pluginApis__.loadPlugins
                            const SafeFunction = globalThis.__pluginApis__.SafeFunction
                        `:``}

                        ${e}
                    })();`}).createScript(e);if(n===`2.1`){let n=er(t.name,`2.1`,(t.script?.length??0)*2);e=(await Tn(t.script)).modifiedCode;try{Function(r(e))(),H(t.name,n)}catch(e){H(t.name,n,e),console.error(e)}}else if(e=t.script,j.db.allowV2Plugin){let n=er(t.name,`2.0`,(t.script?.length??0)*2);try{Function(r(e))(),H(t.name,n)}catch(e){H(t.name,n,e),console.error(e)}console.warn(`Plugin 2.0 support is deprecated and disabled by default. Please update plugin "${t.name}" to API version 3.0`)}else console.warn(`Plugin 2.0 is disabled by default. Enable deprecated V2.0 plugin support in advanced settings to run plugin "${t.name}", and please update it to API version 3.0`)}}async function Va(e){let t=[];for(let n of e)if(j.db.plugins.find(e=>e.name===n.name&&e.script===n.script))console.warn(`Plugin "${n.name}" already exists, skipping installation via plugin.`);else{if(n.version!==`3.0`){console.warn(`Plugin "${n.name}" has version "${n.version}", which is not supported for installation via plugin. Only API version 3.0 plugins can be installed via plugin. Skipping installation of this plugin.`);continue}let e=j.db.plugins.some(e=>e.name===n.name)?y.confirmReplacePluginViaPlugin:y.confirmInstallPluginViaPlugin;await $e(e.replace(`{plugin}`,n.name))&&t.push(n)}return t}export{Yn as _,Fa as a,Kn as b,Z as c,ka as d,ya as f,ir as g,Lr as h,Pa as i,Na as l,zr as m,za as n,Q as o,ba as p,Va as r,Ba as s,$ as t,Ma as u,Qn as v,hn as x,rr as y};