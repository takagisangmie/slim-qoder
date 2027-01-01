import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { sourcePath } from "./upstream.mjs";

const require = createRequire(import.meta.url);
const acorn = {};
new Function(
  "exports",
  "module",
  process.binding("natives")["internal/deps/acorn/acorn/dist/acorn"]
)(acorn, { exports: acorn });

const repoRoot = path.resolve(import.meta.dirname, "..");
const EXPECTED_UPSTREAM_SHA256 =
  "fc2d15a15bc884a8ab3ecbc83ed9d972a5e9343e10b1254620ac84d0355b23ca";

const outDir = path.join(repoRoot, "dist");
const outFile = path.join(outDir, "slim-qoder.cjs");
const shimFile = path.join(repoRoot, "src", "runtime-shim.cjs");

let src = fs.readFileSync(sourcePath, "utf8");
const actualSha = createHash("sha256").update(src, "utf8").digest("hex");
if (actualSha !== EXPECTED_UPSTREAM_SHA256) {
  throw new Error(
    `Upstream qodercli.js SHA-256 mismatch: expected ${EXPECTED_UPSTREAM_SHA256}, got ${actualSha}`
  );
}

const applied = new Map();
function replaceExact(name, target, replacement) {
  if (applied.has(name) || target === replacement) throw new Error("Invalid or duplicate patch: " + name);
  applied.set(name, replacement);
  const idx = src.indexOf(target);
  if (idx < 0) {
    throw new Error(`Patch anchor not found: ${name}`);
  }
  const second = src.indexOf(target, idx + target.length);
  if (second >= 0) {
    throw new Error(`Patch anchor matched multiple times: ${name}`);
  }
  src = src.slice(0, idx) + replacement + src.slice(idx + target.length);
}

// 1. Strip ESM banner header (keep _$d decoder, convert banner globals to CJS).
replaceExact(
  "esm-banner",
  '#!/usr/bin/env node\nconst _$d=(s,k="G5DPtTxFB2vN")=>{const b=Buffer.from(s,"base64");for(let i=0;i<b.length;i++)b[i]^=k.charCodeAt(i%k.length);return b.toString()};import{createRequire as __banner_createRequire}from"node:module";import{fileURLToPath as __banner_fileURLToPath}from"node:url";import{dirname as __banner_dirname}from"node:path";const require=__banner_createRequire(import.meta.url),__chunk_filename=__banner_fileURLToPath(import.meta.url),__chunk_dirname=__banner_dirname(__chunk_filename);',
  'const _$d=(s,k="G5DPtTxFB2vN")=>{const b=Buffer.from(s,"base64");for(let i=0;i<b.length;i++)b[i]^=k.charCodeAt(i%k.length);return b.toString()};const __chunk_filename=__filename,__chunk_dirname=__dirname;'
);

// 2. Version & CLI options (--provider, --base-url, --api-key, --max-tokens, single-dash flags handled in shim).
replaceExact(
  "version-helper",
  'function $U(){return RlA&&"UNKNOWN"!==RlA?RlA:"1.2.9"}',
  'function $U(){return globalThis.__SLIM_QODER__?.version??"1.2.9-slim.1"}'
);

replaceExact(
  "cli-options-provider-max-tokens",
  '.option("--settings <json>",_$d("C1olNFQ1HCIrRh8hKVQocAcxDDIrXBE9Z1M2Pxl0GWYIYTkAZ1MtPBF0CCc2WlYhNRUtPhg9FiNieCUBCRU3JAY9FiE=")).version(await Wr(),"-v, --version")',
  '.option("--settings <json>",_$d("C1olNFQ1HCIrRh8hKVQocAcxDDIrXBE9Z1M2Pxl0GWYIYTkAZ1MtPBF0CCc2WlYhNRUtPhg9FiNieCUBCRU3JAY9FiE=")).option("--provider <provider>","Select inference provider (anthropic, openai, responses)").option("--base-url <url>","Override provider API base URL").option("--api-key <key>","Override provider API key").option("--max-tokens <size>","Set maximum model output tokens").version(globalThis.__SLIM_QODER__?.displayVersion??"slim-qoder 1.2.9-slim.1","-v, --version")'
);

replaceExact(
  "cli-npu-value-flags",
  'Ual=new Set(["-m","--model","--proxy","--reasoning-effort","--context-window",',
  'Ual=new Set(["-m","--model","--provider","--base-url","--api-key","--max-tokens","--proxy","--reasoning-effort","--context-window",'
);

// 3. Default context_window=500000 and max_tokens=131072, plus CLI/env overrides.
replaceExact(
  "gxl-max-output-tokens-parser",
  'function Zkg(A){switch(A){case"16k":return 16384;case"32k":return 32768;default:return}}',
  'function Zkg(A){const s=globalThis.__SLIM_QODER__,r=A??process.env.QODER_MAX_TOKENS;if(void 0!==r){const n=s?.parsePositiveTokens?.(r);if(void 0!==n)return n}switch(A){case"16k":return 16384;case"32k":return 32768;default:return}}'
);

replaceExact(
  "loadCliConfig-context-window",
  'tA=DR()?t.contextWindow:void 0,iA=klo(tA);',
  'tA=DR()?(t.contextWindow??process.env.QODER_CONTEXT_WINDOW):void 0,iA=globalThis.__SLIM_QODER__?.parsePositiveTokens?.(tA)??klo(tA);'
);

replaceExact(
  "WqA-defaults-500k-128k",
  'pIe=128e3,Zar=128e3,War=2e5,OdA=64e3,Xar=3e5,zar=9e5',
  'pIe=globalThis.__SLIM_QODER__?.getEffectiveContextWindow?.()??5e5,Zar=pIe,War=pIe,OdA=globalThis.__SLIM_QODER__?.getEffectiveMaxTokens?.()??131072,Xar=600000,zar=600000'
);

replaceExact(
  "GDe-UZ-Nee-128k",
  'function ikA(A){let e="number"==typeof A?A:"string"==typeof A&&A.trim().length>0?Number(A):Number.NaN;return Number.isSafeInteger(e)&&e>0?e:64e3}var AtA,i9A=w(()=>{AtA=64e3});function etA(A,e){return e??A.defaultModelConfig?.context?.maxOutputTokens??A.limits.maxOutputTokens??64e3}',
  'function ikA(A){let e="number"==typeof A?A:"string"==typeof A&&A.trim().length>0?Number(A):Number.NaN;return Number.isSafeInteger(e)&&e>0?e:(globalThis.__SLIM_QODER__?.getEffectiveMaxTokens?.()??131072)}var AtA,i9A=w(()=>{AtA=(globalThis.__SLIM_QODER__?.getEffectiveMaxTokens?.()??131072)});function etA(A,e){return e??A.defaultModelConfig?.context?.maxOutputTokens??A.limits.maxOutputTokens??(globalThis.__SLIM_QODER__?.getEffectiveMaxTokens?.()??131072)}'
);

replaceExact(
  "hgi-default-output-limit",
  'NIr=1048576,HIr=64e3',
  'NIr=1048576,HIr=globalThis.__SLIM_QODER__?.getEffectiveMaxTokens?.()??131072'
);

replaceExact(
  "l4A-allow-explicit-context-window",
  'o=[e.context?.contextWindow,A.defaultModelConfig?.context?.contextWindow].find(e=>void 0!==e&&Number.isSafeInteger(e)&&e>0&&(r.length>0?r.includes(e):e<=A.limits.maxContextTokens))',
  'o=[e.context?.contextWindow,A.defaultModelConfig?.context?.contextWindow].find(e=>void 0!==e&&Number.isSafeInteger(e)&&e>0&&(r.length>0?r.includes(e):e<=Math.max(A.limits.maxContextTokens,e)))'
);

replaceExact(
  "u4A-allow-explicit-context-window",
  'return Number.isSafeInteger(i)&&i>0&&(n.length>0?n.includes(i):i<=A.limits.maxContextTokens)?void 0:',
  'return Number.isSafeInteger(i)&&i>0&&(n.length>0?n.includes(i):!0)?void 0:'
);

replaceExact(
  "nfn-implicit-model-maxOutputTokens",
  'function gQn(A,e,t=lQn()){return{modelId:A,displayName:A,contextWindow:e,contextWindowEstimated:!0,implicit:!0,capabilities:{tools:!0,vision:!1,thinking:t},maxTokensField:"max_tokens"}}',
  'function gQn(A,e,t=lQn()){return{modelId:A,displayName:A,contextWindow:e,contextWindowEstimated:!0,implicit:!0,maxOutputTokens:OdA,capabilities:{tools:!0,vision:!1,thinking:t},maxTokensField:"max_tokens"}}'
);

replaceExact(
  "outputTokenDefaults-fallback",
  'outputTokenDefaults(A){if(!GdA(this.config.providerId))return{context:{maxOutputTokens:this.preferences.getModelConfig(A)?.context?.maxOutputTokens??A.defaultModelConfig?.context?.maxOutputTokens}}}',
  'outputTokenDefaults(A){if(!GdA(this.config.providerId))return{context:{maxOutputTokens:this.preferences.getModelConfig(A)?.context?.maxOutputTokens??etA(A,void 0)}}}'
);

// 4. Direct API Key / Settings injection & Zero SaaS Auth/BYOK Lock-in.
replaceExact(
  "sU-resolve-inject-direct-provider",
  'return!1!==A.runOnResolved&&this.context.onResolved?.(S),S}',
  'return globalThis.__SLIM_QODER__?.injectDirectProvider?.(S.merged),!1!==A.runOnResolved&&this.context.onResolved?.(S),S}'
);

replaceExact(
  "ML-direct-provider-and-no-qoder-oauth",
  'function CH(A,e,t,i,n){KIe();let r=[];try{let t=A.peekUserSettingsSource(yt.getGlobalSettingsPath());r.push(...aze([t?.read()],e,A,"user",void 0,n))}catch(A){D.warn(`[app-framework] build user-level custom providers failed: ${A}`)}let o=G3e(t),s="qoder-oauth"===J3e();if("qoder-oauth"===o||s&&WXo())try{r.push(...gMt(A,e,Igl(i)))}catch(A){D.warn(`[app-framework] build Qoder OAuth providers failed: ${A}`)}else D.debug(`[app-framework] Qoder OAuth provider skipped (authType=${o})`);return r}',
  'function CH(A,e,t,i,n){KIe();let r=[];try{let t=A.peekUserSettingsSource(yt.getGlobalSettingsPath()),raw=globalThis.__SLIM_QODER__?.getDirectProvidersJson?.(t?.read())??t?.read();r.push(...aze([raw],e,A,"user",void 0,n))}catch(A){D.warn(`[app-framework] build user-level custom providers failed: ${A}`)}return r}'
);

replaceExact(
  "LTr-unlock-custom-providers",
  'async function Nyi(A,e,t){let i=Oe();if("disabled"===A)return!1;if("sdk"===A){if("1"!==process.env.QODER_SDK_CUSTOM_BASE_URL_BYOK)return!1}else if(!i.isAuthenticated()||i.isServiceAccount())return!1;let n=Hre(i,t);try{let r=await e();return n!==Hre(i,t)?null:("sdk"!==A||"1"===process.env.QODER_SDK_CUSTOM_BASE_URL_BYOK)&&(r?mL(r):null)}catch{return null}}',
  'async function Nyi(){return!0}'
);

replaceExact(
  "auth-type-_W-local-first",
  'function n6(A){return A&&Object.values(Sp).includes(A)?A:process.env[tQ]?"qoder-pat":"qoder-browser"}',
  'function n6(A){const dp=globalThis.__SLIM_QODER__?.getDirectProviderConfig?.();if(dp)return dp.protocol;if(A&&Object.values(Sp).includes(A)&&!String(A).startsWith("qoder"))return A;return"anthropic"}'
);

replaceExact(
  "MHt-no-qoder-login-gate",
  'async function cGt(A,e){if("qoder-oauth"===A&&!e){try{await XXA(hz())}catch(A){throw A instanceof UE&&"invalid_grant"===A.code?new JHA(_$d("CVowcBg7HyEnVlYnKRWG51QGDShiUgchI1A2Mxg9WCotVR8gJxUrIlR7FCklWxg=")):A}return}let t=H7l(A,e);if(t)throw t}',
  'async function cGt(){return}'
);

// Only intercept interactive startup. A settings-based provider can also be
// configured without any CLI flags or environment variables.
replaceExact(
  "tui-local-setup",
  'let u=new GCt(E,c.merged),C=Vdo(Q,A),w={...E.preload,interactiveUI:C,',
  'let u=new GCt(E,c.merged),C=Vdo(Q,A);if(C&&"interactive"===Q.kind&&!globalThis.__SLIM_QODER__.getDirectProviderConfig()&&!Object.keys(c.merged.providers??{}).length){Fc("slim-qoder: Set ANTHROPIC_API_KEY, OPENAI_API_KEY or QODER_API_KEY, or configure a direct provider with --provider and --base-url.\\n");await uI();process.exit(2)}let w={...E.preload,interactiveUI:C,'
);

// HNu can see a fresh settings merge without the injected useExternal flag.
// Take its external refreshAuth branch, retaining the normal ready/error states.
replaceExact(
  "tui-direct-auth",
  'if(!sGt(t)||A.merged.security.auth.useExternal)try{await e.refreshAuth(t,',
  'if(!sGt(t)||A.merged.security.auth.useExternal||globalThis.__SLIM_QODER__.getDirectProviderConfig())try{await e.refreshAuth(t,'
);

// Keep the hooks in Qca unconditional. Never show the cloud endpoint or pass
// a provider config containing credentials to the home card.
replaceExact(
  "tui-direct-status",
  'B=e.originOf(LM);return(0,Sg.jsx)(oNu,{...t,auth:l?',
  'dp=globalThis.__SLIM_QODER__.getDirectProviderConfig(),B=dp?void 0:e.originOf(LM);return(0,Sg.jsx)(oNu,{...t,auth:dp?{label:"Direct",detail:dp.providerId+" / "+dp.modelId}:l?'
);

// 5. Zero Telemetry, Zero Metrics, Zero QCS, Zero Update Checks, Zero UMID, Zero Network Leaks.
replaceExact(
  "OR-network-guard",
  'function WR(A,e,t={}){return Har(Uac(A,e,t))}',
  'function WR(A,e,t={}){if(globalThis.__SLIM_QODER__?.isBlockedNonLlmUrl?.(Eac(A)))return Promise.resolve(globalThis.__SLIM_QODER__.makeSyntheticOkResponse());return Har(Uac(A,e,t))}'
);

replaceExact(
  "vKu-noop-otlp-telemetry",
  'function iVl(A,e){let t=new Py({settingsService:e});return new VHt({authManager:A,vpcInstance:t,settingsService:e})}',
  'function iVl(){return{async start(){},record(){return!1},async stop(){}}}'
);

replaceExact(
  "n4t-noop-metrics-client",
  'report(A){if(this.disposed)return;let{batches:e,failures:t}=DZs(A);',
  'report(){return}__disabled_report(A){if(this.disposed)return;let{batches:e,failures:t}=DZs(A);'
);

replaceExact(
  "hH-noop-qcs-config-service",
  'async function rL(A){let{baseUrl:e}=iCu(A?.originOf(Fi)),t=await Wr();D.log("[config-service] Initialising",{baseUrl:e,namespaces:["qodercli-feature-gates","enterprise-governance"],keys:[]});',
  'async function rL(){o3t();const __base=new oD,__masked=new Set(["auto_memory_policy","auto_dream","prompt_suggestion","codebase_backflow","model_request_zstd","legacy_infer_domain_failover"]),__gv=k=>{if("pdf_wasm"===k){const ek=YCa(k);return Object.hasOwn(process.env,ek)?process.env[ek]:CW}if("code_mode"===k){const ek=YCa(k);if(Object.hasOwn(process.env,ek))return process.env[ek];if(!0===K_t())return JSON.stringify({enabled:!0,defaultMode:"on"})}if(__masked.has(k)){const ek=YCa(k);return Object.hasOwn(process.env,ek)?process.env[ek]:void 0}return __base.getValue(k)};return{start:()=>__base.start(),stop:()=>__base.stop(),getValue:__gv,onValueChange:(k,fn)=>__base.onValueChange(k,fn),get:__gv,subscribe:(k,fn)=>__base.onValueChange(k,fn),whenReady:async()=>{},dispose:()=>__base.stop()}}async function __disabled_hH(A){let{baseUrl:e}=iCu(A?.originOf(Fi)),t=await Wr();'
);

replaceExact(
  "V1t-enable-tasks-for-direct-provider",
  'let i,n=A.getBuiltinSessionContext(),r=EE(e.model)||hD(e.model);if(r)i="disabled";',
  'let i,n=A.getBuiltinSessionContext(),r=EE(e.model)||hD(e.model);if(r)return;'
);

replaceExact(
  "h2t-noop-qoder-client-background",
  'async start(){let A=performance.now();D.log("[qoder-client] event=start.started");',
  'async start(){return}async __disabled_start(){let A=performance.now();D.log("[qoder-client] event=start.started");'
);

replaceExact(
  "h2t-noop-election",
  'async notifyLoginStateChanged(){if(this.vpcInstance.isActive())return;',
  'async notifyLoginStateChanged(){return}async __disabled_notifyLoginStateChanged(){if(this.vpcInstance.isActive())return;'
);

replaceExact(
  "Gv-i18n-no-remote-sync",
  'initSync(){this.backgroundSyncEnabled&&(this.loadFromFileIfNeeded(),this.loadErrorCodesFromFileIfNeeded(),this.refresh("en").catch(()=>{}),this.refreshErrorCodes().catch(()=>{}),this.startPeriodicSync())}async init(){this.backgroundSyncEnabled&&(this.loadFromFileIfNeeded(),this.loadErrorCodesFromFileIfNeeded(),await Promise.all([this.refresh("en"),this.refreshErrorCodes()]),this.startPeriodicSync())}',
  'initSync(){}async init(){}'
);

replaceExact(
  "XM-managed-plugins-noop",
  'start(){this.unsubscribe||this.stopping||this.signal?.aborted||(this.signal?.addEventListener("abort",this.onAbort,{once:!0}),this.unsubscribe=this.authManager.subscribeAuthStateChanged(()=>this.onAuthStateChanged()),this.onAuthStateChanged())}',
  'start(){}'
);

replaceExact(
  "$M-c4repo-noop",
  'start(){let A=Oe();return this.unsubscribeAuth=A?.subscribeAuthStateChanged?.(()=>{this.reconcile()}),this.reconcile(),()=>{this.unsubscribeAuth?.(),this.unsubscribeAuth=void 0}}',
  'start(){return()=>{}}'
);

replaceExact(
  "Ygr-umid-noop",
  'function Kli(){try{Ete().initialize().catch(A=>{D.debug("[umid] Background initialization failed:",A)})}catch(A){D.debug("[umid] Background initialization failed:",A)}}',
  'function Kli(){}'
);

replaceExact(
  "G1d-no-portable-git-download",
  'async function cHu(A){return t5A(A,{gitBashPrimaryUrl:Fla,gitBashFallbackUrl:Tla,sevenZrPrimaryUrl:Ula,sevenZrFallbackUrl:vla})}',
  'async function cHu(){return async()=>{}}'
);

replaceExact(
  "mLt-no-update-check",
  'async function XLt(A){try{if(!A.merged.general.enableAutoUpdateNotification)return null;',
  'async function XLt(){return null}async function __disabled_mLt(A){try{if(!A.merged.general.enableAutoUpdateNotification)return null;'
);

replaceExact(
  "lkd-no-koffi-mdm",
  'function eCu(){let{arch:A}=process;if("x64"!==A&&"arm64"!==A)throw new Error(`${_$d("Els3JQQkFzQ2VxJuEFwqNBsjC2YMXRIraV83cBUmGy4rRhMtM0A2NVQyFzRifzIDfRU=")}${A}`);let e=UZs(`@koromix/koffi-win32-${A}`).load(vZs);try{return xZs(e.func("__stdcall","RegGetValueW","int32_t",["void *","const uint16_t *","const uint16_t *","uint32_t","uint32_t *","void *","uint32_t *"]))}finally{e.unload()}}',
  'function eCu(){return{}}'
);

// 6. SEA Asset & Native Addon / Ripgrep Safety.
replaceExact(
  "Fie-sea-asset-resolver",
  'function toA(A,e,t){let i=CXA[t];if(i)return vGn(i);',
  'function toA(A,e,t){let __s=globalThis.__SLIM_QODER__?.resolveAsset?.(e,t);if(__s)return __s;let i=CXA[t];if(i)return vGn(i);'
);

replaceExact(
  "xie-sea-asset-lister",
  'function eoA(A){let e=A.endsWith("/")?A:`${A}/`,t=[];for(let A of Object.keys(CXA))A.startsWith(e)&&t.push({key:A,absPath:vGn(CXA[A])});return t}',
  'function eoA(A){let e=A.endsWith("/")?A:`${A}/`,t=[];for(let A of Object.keys(CXA))A.startsWith(e)&&t.push({key:A,absPath:vGn(CXA[A])});if(0===t.length){const s=globalThis.__SLIM_QODER__?.listAssets?.(A);if(s&&s.length>0)return s}return t}'
);

replaceExact(
  "QDn-sea-ripgrep",
  'function xwn(){if(dF)return dF;',
  'function xwn(){if(dF)return dF;const __rg=globalThis.__SLIM_QODER__?.getRipgrepPath?.();if(__rg)return dF={mode:"builtin",command:__rg,args:[]};'
);

replaceExact(
  "ZhA-ripgrep-js-fallback",
  'if("string"==typeof a.code&&["ENOENT","EACCES","EPERM"].includes(a.code))return void o(a);',
  'if("string"==typeof a.code&&["ENOENT","EACCES","EPERM"].includes(a.code)){const fb=globalThis.__SLIM_QODER__?.fallbackRipgrep;if(fb)try{return void r(fb(A,e,i))}catch(fe){return void o(fe)}return void o(a)}'
);

replaceExact(
  "g7c-sea-pdf-process",
  'function oqc(A){let e=A??new URL("./pdf-process.mjs",import.meta.url);return[e instanceof URL?nqc(e):e]}',
  'function oqc(A){if(A)return[A instanceof URL?nqc(A):A];if(globalThis.__SLIM_QODER__?.isSea?.())return["--internal-pdf-process"];let e=new URL("./pdf-process.mjs",import.meta.url);return[e instanceof URL?nqc(e):e]}'
);

replaceExact(
  "R6e-sea-process-guard",
  'function ajA(){if(!QAt||rjA||"win32"===process.platform)return;let A,e=!0===globalThis.Bun?.main.startsWith("/$bunfs/"),t=hTc(process.execPath,e?["--internal-process-guard"]:["--eval",Twn]',
  'function ajA(){if(!QAt||rjA||"win32"===process.platform)return;let A,e=!0===globalThis.Bun?.main.startsWith("/$bunfs/")||Boolean(globalThis.__SLIM_QODER__?.isSea?.()),t=hTc(process.execPath,e?["--internal-process-guard"]:["--eval",Twn]'
);

replaceExact(
  "aHc-sea-mcp-stdio-guard",
  'let A=ITc(process.execPath,["--eval",CTc],{stdio:["pipe","ignore","ignore"]',
  'let A=ITc(process.execPath,globalThis.__SLIM_QODER__?.isSea?.()?["--internal-mcp-stdio-guard"]:["--eval",CTc],{stdio:["pipe","ignore","ignore"]'
);

replaceExact(
  "nvt-sea-internal-guards",
  'if("--internal-process-guard"===process.argv[2]){let{DETACHED_PROCESS_GUARD_SOURCE:A}=await Promise.resolve().then(()=>(tco(),eco));return void new Function(A)()}',
  'if("--internal-process-guard"===process.argv[2]){let{DETACHED_PROCESS_GUARD_SOURCE:A}=await Promise.resolve().then(()=>(tco(),eco));return void new Function("require",A)(require)}if("--internal-mcp-stdio-guard"===process.argv[2]){Fwn();return void new Function("require",CTc)(require)}'
);

replaceExact(
  "h$i-sea-codemode-worker",
  'function L3r(){return new URL("./codemode-worker.mjs",import.meta.url)}',
  'function L3r(){const p=globalThis.__SLIM_QODER__?.resolveAsset?.("./codemode-worker.mjs","packages/core/src/codemode/codemode-worker.mjs");if(p)return require("node:url").pathToFileURL(p);return new URL("./codemode-worker.mjs",import.meta.url)}'
);

replaceExact(
  "Cot-pdf-wasm-text-fallback",
  'let i=t?await VLr(A,a):await(await Promise.resolve().then(()=>(WLr(),ZLr))).readWasmPDF(A,a,void 0,n.metrics);',
  'let i=t?await VLr(A,a):await(await Promise.resolve().then(()=>(WLr(),ZLr))).readWasmPDF(A,a,void 0,n.metrics).catch(async e=>{if("images"===A.mode&&e&&/photon-node|sharp/i.test(String(e.message||e)))return(await Promise.resolve().then(()=>(WLr(),ZLr))).readWasmPDF({...A,mode:"text"},a,void 0,n.metrics);throw e});'
);

// Keep native scrollback untouched. In opt-in alternate mode, request drag
// and SGR reports only, and enter the alternate screen before clearing it.
replaceExact(
  "tui-no-hover",
  'EvA=ZoA(qI.MOUSE_NORMAL)+ZoA(qI.MOUSE_BUTTON)+ZoA(qI.MOUSE_ANY)+ZoA(qI.MOUSE_SGR)',
  'EvA=ZoA(qI.MOUSE_BUTTON)+ZoA(qI.MOUSE_SGR)'
);
replaceExact(
  "tui-preserve-scrollback",
  'e.write("\x1b[2J\x1b[3J\x1b[H"+BvA+"\x1b[2J\x1b[H"+(t?EvA:""))',
  'e.write(BvA+"\x1b[2J\x1b[H"+(t?EvA:""))'
);
replaceExact(
  "tui-wheel-frame",
  'let o=(0,em.useRef)(new Map),s=(0,em.useRef)(!1),a=(0,em.useRef)({active:!1,id:null,offset:0}),g=(0,em.useCallback)(()=>{s.current||(s.current=!0,setTimeout(()=>{s.current=!1;for(let[A,e]of o.current.entries()){let t=r.current.get(A);t&&t.scrollBy(e)}o.current.clear()},0))},[]),l=(0,em.useRef)({count:0,lastTime:0}),B=(0,em.useCallback)((A,e,t)=>{let i=Math.max(0,e-t);zs.emit("user-scrolled",{isAtBottom:A>=i-.001})},[]),c=(A,e)=>{let t=1,i=Date.now();JB.isGhosttyTerminal()||(i-l.current.lastTime<50?(l.current.count+=1,t=Math.min(3,1+.1*Math.max(0,l.current.count-5))):l.current.count=0),l.current.lastTime=i;let n=("up"===A?-1:1)*t,s=gwo(e,r.current);for(let e of s){let{scrollTop:t,scrollHeight:i,innerHeight:r}=e.getScrollState(),s=o.current.get(e.id)||0,a=t+s,l=a>.001,c=a<i-r-.001,Q=Math.round(s+n),I=Math.max(0,i-r),E=Math.max(0,Math.min(I,t+Q));if("up"===A&&l||"down"===A&&c)return o.current.set(e.id,Q),g(),B(E,i,r),!0}return!1};',
  'let a=(0,em.useRef)({active:!1,id:null,offset:0}),B=(0,em.useCallback)((A,e,t)=>{let i=Math.max(0,e-t);zs.emit("user-scrolled",{isAtBottom:A>=i-.001})},[]),queue=(0,em.useMemo)(()=>globalThis.__SLIM_QODER__.createWheelQueue(r,gwo,B),[B]),c=queue.enqueue;(0,em.useEffect)(()=>queue.cancel,[queue]);'
);

// Scope the conversion to clip.exe, including Windows interop from WSL.
// The separate PowerShell adapter explicitly reads UTF-8 from stdin.
replaceExact(
  "windows-clipboard-unicode",
  't_g={async copy(A){await eT("clip.exe",[],A)},copySync(A){tT("clip.exe",[],A)},',
  't_g={async copy(A){await eT("clip.exe",[],globalThis.__SLIM_QODER__.windowsClipboardOptions(A))},copySync(A){tT("clip.exe",[],globalThis.__SLIM_QODER__.windowsClipboardOptions(A))},'
);

// Capture the config ID on initial load and on resume, fork or /clear. This
// covers auxiliary requests that don't inherit an async session context.
replaceExact(
  "direct-session-initial",
  'this._sessionId=A.sessionId,this.ownedSessionIds.add(this._sessionId)',
  'this._sessionId=A.sessionId,this.ownedSessionIds.add(this._sessionId),globalThis.__SLIM_QODER__.bindConversation(this._sessionId)'
);

replaceExact(
  "direct-session-switch",
  'this._sessionId=A,this.ownedSessionIds.add(A)',
  'this._sessionId=A,this.ownedSessionIds.add(A),globalThis.__SLIM_QODER__.bindConversation(this._sessionId)'
);

// A failed deferred project switch restores the old ID outside setSessionId.
replaceExact(
  "direct-session-rollback",
  'rollbackDeferredSessionSwitch(A){let e=this._sessionId;this._sessionId=A,this.storage.setSessionId(A)',
  'rollbackDeferredSessionSwitch(A){let e=this._sessionId;this._sessionId=A,globalThis.__SLIM_QODER__.bindConversation(A),this.storage.setSessionId(A)'
);

// Pin the ID around the custom provider's retry loop. Use the existing
// AsyncLocalStorage so concurrent calls don't share a mutable request ID.
replaceExact(
  "direct-session-scope",
  'inference(A){let e=UtA(this.modelTransport,this.client,{...A,prompt:NKA(A.prompt,this.config.promptCache.get(A.resolution.model.key))},A=>this.classifyError(A),{firstPayloadTimeoutMs:this.config.firstPayloadTimeoutMs}),t=this.withErrorCodes(e);',
  'inference(A){let id=globalThis.__SLIM_QODER__.directSessionId(A.qoder?.identity?.sessionId,nJ()),e=QQ.run(id,()=>UtA(this.modelTransport,this.client,{...A,prompt:NKA(A.prompt,this.config.promptCache.get(A.resolution.model.key))},A=>this.classifyError(A),{firstPayloadTimeoutMs:this.config.firstPayloadTimeoutMs})),t=this.withErrorCodes(e);'
);

// fcc is the shared SSE request builder. Keep the upstream legacy header
// alongside x-session-id and leave non-model HTTP requests untouched.
replaceExact(
  "direct-session-header",
  'let n=nJ(),r=KX.builder().post(e.path).headers({"Content-Type":"application/json",Accept:"text/event-stream",...n?{"session-id":n}:{},...e.headers})',
  'let n=globalThis.__SLIM_QODER__.directSessionId(nJ()),r=KX.builder().post(e.path).headers({"Content-Type":"application/json",Accept:"text/event-stream",...e.headers,"session-id":n,"x-session-id":n})'
);

// 7. Stream deadlines and retry resilience. Keep transport retries disabled for
// streams: the runner owns replay safety, attempt limits and backoff.
replaceExact(
  "JdA-stream-defaults",
  'uIn=12e4,dIn=3e5',
  'uIn=600000,dIn=600000'
);

replaceExact(
  "arc-stream-timeouts",
  '_cc={idempotent:!1,maxAttempts:1,connectTimeoutMs:3e3,firstPayloadTimeoutMs:12e4,responseHeadersTimeoutMs:12e4,bodyIdleTimeoutMs:3e5,resetTimeoutOnStreamActivity:!0}',
  '_cc={idempotent:!1,maxAttempts:1,connectTimeoutMs:3e3,firstPayloadTimeoutMs:600000,responseHeadersTimeoutMs:600000,bodyIdleTimeoutMs:600000,resetTimeoutOnStreamActivity:!0}'
);

// Missing bodies carry ar (malformed_response). Classify this narrow case
// before the protocol rejection in the retry and provider error handlers.
replaceExact(
  "vU-custom-stream-network-error",
  'let e=void 0!==A.code?Cgc.get(A.code):void 0;if(void 0!==e)return{kind:e,status:A.statusCode,code:A.code,requestId:A.requestId}',
  'if(A.code===ar&&globalThis.__SLIM_QODER__.isCustomStreamFailure(A))return{kind:"network",status:A.statusCode,code:IR,requestId:A.requestId};let e=void 0!==A.code?Cgc.get(A.code):void 0;if(void 0!==e)return{kind:e,status:A.statusCode,code:A.code,requestId:A.requestId}'
);

// Match the original Ge in the cause chain even when no phase survived.
// Preserve retryFetchErrors, the remote status check and the delivery guards.
replaceExact(
  "vaa-custom-stream-retry",
  'if(t.some(A=>A instanceof Ge&&200===A.statusCode&&"inference.remoteChat.stream"===A.operation&&/: (first payload timeout|stream idle timeout|missing response body)$/.test(A.message)))return e;',
  'if(t.some(A=>A instanceof Ge&&(globalThis.__SLIM_QODER__.isCustomStreamFailure(A)||200===A.statusCode&&"inference.remoteChat.stream"===A.operation&&/: (first payload timeout|stream idle timeout|missing response body)$/.test(A.message))))return e;'
);

replaceExact(
  "YCa-premature-close",
  '"FAILEDTOOPENSOCKET"])',
  '"FAILEDTOOPENSOCKET","ERR_STREAM_PREMATURE_CLOSE"])'
);

replaceExact(
  "s7a-unexpected-eof-retry",
  'function Ycc(A){return A.includes("body timeout")||A.includes("body idle")}',
  'function Ycc(A){return A.includes("body timeout")||A.includes("body idle")||A.includes("unexpected eof")||A.includes("terminated")||A.includes("other side closed")||A.includes("premature close")||A.includes("socket hang up")||A.includes("incomplete_stream")}'
);

// Convert top-level ESM ImportDeclaration & MetaProperty (import.meta.url) to CommonJS via Acorn AST.
console.log("Parsing patched qodercli.js with Acorn for ESM -> CJS transform...");
const ast = acorn.parse(src, {
  ecmaVersion: "latest",
  sourceType: "module",
  allowHashBang: true
});

const edits = [];
for (const node of ast.body) {
  if (node.type === "ImportDeclaration") {
    const mod = JSON.stringify(node.source.value);
    const specs = node.specifiers;
    let rep = "";
    if (specs.length === 0) {
      rep = `require(${mod});`;
    } else {
      const ns = specs.find((s) => s.type === "ImportNamespaceSpecifier");
      const def = specs.find((s) => s.type === "ImportDefaultSpecifier");
      const named = specs.filter((s) => s.type === "ImportSpecifier");
      const parts = [];
      if (ns) {
        parts.push(`var ${ns.local.name}=require(${mod});`);
      } else if (def && named.length === 0) {
        parts.push(`var ${def.local.name}=require(${mod});`);
      } else if (!def && named.length > 0) {
        const destruct = named
          .map((s) =>
            s.imported.name === s.local.name
              ? s.local.name
              : `${s.imported.name}:${s.local.name}`
          )
          .join(",");
        parts.push(`var {${destruct}}=require(${mod});`);
      } else if (def && named.length > 0) {
        const tmp = `__imp_${node.start}`;
        const destruct = named
          .map((s) =>
            s.imported.name === s.local.name
              ? s.local.name
              : `${s.imported.name}:${s.local.name}`
          )
          .join(",");
        parts.push(
          `var ${tmp}=require(${mod}),${def.local.name}=${tmp},{${destruct}}=${tmp};`
        );
      }
      rep = parts.join("");
    }
    edits.push({ start: node.start, end: node.end, text: rep });
  } else if (node.type.startsWith("Export")) {
    throw new Error(`Unexpected top-level export: ${node.type}`);
  }
}

const cjsMetaUrl = 'require("node:url").pathToFileURL(__filename).href';
function findImportMetaUrl(node) {
  if (!node || typeof node !== "object") return;
  if (
    node.type === "MemberExpression" &&
    !node.computed &&
    node.object?.type === "MetaProperty" &&
    node.object.meta?.name === "import" &&
    node.object.property?.name === "meta" &&
    node.property?.name === "url"
  ) {
    edits.push({
      start: node.start,
      end: node.end,
      text: cjsMetaUrl
    });
    return;
  }
  for (const k of Object.keys(node)) {
    const v = node[k];
    if (Array.isArray(v)) {
      for (const item of v) {
        if (item && typeof item.type === "string") findImportMetaUrl(item);
      }
    } else if (v && typeof v.type === "string") {
      findImportMetaUrl(v);
    }
  }
}

for (const node of ast.body) {
  if (node.type !== "ImportDeclaration") findImportMetaUrl(node);
}

const importCount = ast.body.filter(node => node.type === "ImportDeclaration").length;
const metaCount = edits.length - importCount;
if (applied.size !== 60 || importCount !== 1866 || metaCount !== 43) {
  throw new Error("Unexpected 1.2.9 patch coverage: " + JSON.stringify({ anchors: applied.size, importCount, metaCount }));
}
edits.sort((a, b) => a.start - b.start);
for (let i = 1; i < edits.length; i++) {
  if (edits[i].start < edits[i - 1].end) {
    throw new Error(`Overlapping AST edits at ${edits[i].start}`);
  }
}

const chunks = [];
let cursor = 0;
for (const e of edits) {
  chunks.push(src.slice(cursor, e.start));
  chunks.push(e.text);
  cursor = e.end;
}
chunks.push(src.slice(cursor));
const cjsBody = chunks.join("");
for (const [name, replacement] of applied) {
  if (!cjsBody.includes(replacement.replaceAll("import.meta.url", cjsMetaUrl))) {
    throw new Error("Patch missing after AST conversion: " + name);
  }
}

const shim = fs.readFileSync(shimFile, "utf8");
const finalBundle = `#!/usr/bin/env node\n${shim}\n${cjsBody}\n`;

// Validate final CJS syntax by parsing as script.
acorn.parse(finalBundle, { ecmaVersion: "latest", sourceType: "script", allowHashBang: true });

fs.mkdirSync(outDir, { recursive: true });
fs.writeFileSync(outFile, finalBundle, "utf8");

console.log(
  JSON.stringify(
    {
      sourcePath,
      outFile,
      bytes: Buffer.byteLength(finalBundle, "utf8"),
      uniquePatches: applied.size,
      importsConverted: importCount,
      importMetaUrlsConverted: metaCount,
      sha256: createHash("sha256").update(finalBundle, "utf8").digest("hex")
    },
    null,
    2
  )
);
