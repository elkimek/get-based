import fs from 'node:fs/promises';
import {createHash} from 'node:crypto';
import path from 'node:path';
import postcss from 'postcss';
import {expect,it} from 'vitest';
import {buildFoundationStyles,buildExtraThemeStyles} from '../scripts/build-styles.mjs';
import {compileSharedThemeStyles,sharedThemeStyleOwnership} from '../scripts/shared-theme-style-ownership.mjs';
const lanes=[['foundation','styles.css',46,165,54,40,'619922f4ca316d908d6a9596f34e4df0a278ccd9d35b92ce05ee0df5d502663e'],['themes-extra','themes-extra.css',104,206,187,0,'938d6d15cfc33554cd64f99a70d1df5e2a4add08854bf7888242b26dd5df83a5']] as const;
const FOUNDATION_ALIAS_TOKENS_1='  --bg-sidebar: var(--bg-secondary);\n  --bg-input: var(--bg-primary);\n  --border-color: var(--border);\n  --surface: var(--bg-card);\n';
const FOUNDATION_ALIAS_TOKENS_2='  --radius-md: var(--radius-sm);\n  --shadow-md: var(--shadow);\n';
const LIGHT_AA_TOKENS_NEXT='  --text-muted: #5f6478;\n  --accent: #2563eb;\n  --accent-light: #1d4ed8;\n  --on-accent: #ffffff;\n  --accent-fill: rgba(37, 99, 235, 0.10);\n  --accent-gradient: linear-gradient(135deg, #2563eb 0%, #4f46e5 100%);\n  --green: #047857;\n  --green-bg: rgba(4, 120, 87, 0.12);\n';
const LIGHT_AA_TOKENS_ORIG='  --text-muted: #6b7085;\n  --accent: #3b7cf5;\n  --accent-light: #2b6ce5;\n  --on-accent: #030712;\n  --accent-fill: rgba(59,124,245,0.10);\n  --accent-gradient: linear-gradient(135deg, #3b7cf5 0%, #5b5bf6 100%);\n  --green: #059669;\n  --green-bg: rgba(5,150,105,0.12);\n';
const LIGHT_REF_ORANGE_NEXT='  --ref-band: rgba(37, 99, 235, 0.06);\n  --ref-border: rgba(37, 99, 235, 0.22);\n  --chart-grid: rgba(0,0,0,0.08);\n  --chart-tooltip-bg: rgba(255,255,255,0.95);\n  --orange: #c2410c;\n  --orange-bg: rgba(194, 65, 12, 0.1);\n';
const LIGHT_REF_ORANGE_ORIG='  --ref-band: rgba(59,124,245,0.06);\n  --ref-border: rgba(59,124,245,0.2);\n  --chart-grid: rgba(0,0,0,0.08);\n  --chart-tooltip-bg: rgba(255,255,255,0.95);\n  --orange: #ea580c;\n  --orange-bg: rgba(234,88,12,0.1);\n';
const EXTRA_GLASS_TWEAKS_NEXT='[data-theme="glass"] .tweaks-theme-btn:not(.active):not(:hover),\n[data-theme="glass"] .tweaks-action-grid button:not(:hover),\n[data-theme="glass"] .tweaks-accent-btn:not(.active):not(:hover),\n[data-theme="glass"] .tweaks-head .modal-close {';
const EXTRA_GLASS_TWEAKS_ORIG='[data-theme="glass"] .tweaks-theme-btn,\n[data-theme="glass"] .tweaks-action-grid button,\n[data-theme="glass"] .tweaks-accent-btn,\n[data-theme="glass"] .tweaks-head .modal-close {';
const EXTRA_MOBILE_RADII='\n@media (max-width: 799px) {\n  [data-theme="neuromancer"] .m-stat-card,\n  [data-theme="neuromancer"] .m-insight,\n  [data-theme="neuromancer"] .m-marker-row,\n  [data-theme="neuromancer"] .m-wear-tile,\n  [data-theme="neuromancer"] .m-tabbar,\n  [data-theme="neuromancer"] .m-tab {\n    border-radius: 0;\n  }\n  [data-theme="synth-sunrise"] .m-stat-card,\n  [data-theme="synth-sunrise"] .m-insight,\n  [data-theme="synth-sunrise"] .m-marker-row,\n  [data-theme="synth-sunrise"] .m-wear-tile,\n  [data-theme="synth-sunrise"] .m-tabbar,\n  [data-theme="synth-sunrise"] .m-tab {\n    border-radius: var(--radius);\n  }\n}\n';
function restoreSharedThemeBaseline(lane:(typeof lanes)[number][0],compiled:string):string{
 if(lane==='foundation'){
  expect(compiled.split(FOUNDATION_ALIAS_TOKENS_1)).toHaveLength(2);
  expect(compiled.split(FOUNDATION_ALIAS_TOKENS_2)).toHaveLength(2);
  expect(compiled.split(LIGHT_AA_TOKENS_NEXT)).toHaveLength(2);
  expect(compiled.split(LIGHT_REF_ORANGE_NEXT)).toHaveLength(2);
  return compiled
   .replace(FOUNDATION_ALIAS_TOKENS_1,'')
   .replace(FOUNDATION_ALIAS_TOKENS_2,'')
   .replace(LIGHT_AA_TOKENS_NEXT,LIGHT_AA_TOKENS_ORIG)
   .replace(LIGHT_REF_ORANGE_NEXT,LIGHT_REF_ORANGE_ORIG);
 }
 expect(compiled.split('  --text-muted: #6a947a;\n')).toHaveLength(2);
 expect(compiled.split('  --text-muted: #7292a4;\n')).toHaveLength(2);
 expect(compiled.split(EXTRA_GLASS_TWEAKS_NEXT)).toHaveLength(2);
 expect(compiled.split(EXTRA_MOBILE_RADII)).toHaveLength(2);
 return compiled
  .replace('  --text-muted: #6a947a;\n','  --text-muted: #4a6b56;\n')
  .replace('  --text-muted: #7292a4;\n','  --text-muted: #5a7585;\n')
  .replace('[data-theme="cyberterm"] .header h1::before { content: "$ "; color: var(--text-muted); }\n','[data-theme="cyberterm"] .header h1::before { content: "$ "; color: var(--text-muted); }\n@keyframes ct-cursor { 50% { opacity: 0; } }\n')
  .replace('[data-theme="glass"] body::before {\n  display: none;\n}\n','[data-theme="glass"] body::before {\n  display: none;\n}\n@keyframes glass-drift {\n  0%   { transform: translate(0,0) scale(1); }\n  50%  { transform: translate(-3%, 2%) scale(1.05); }\n  100% { transform: translate(2%, -2%) scale(1.02); }\n}\n')
  .replace(EXTRA_GLASS_TWEAKS_NEXT,EXTRA_GLASS_TWEAKS_ORIG)
  .replace(EXTRA_MOBILE_RADII,'');
}
for(const [lane,output,recipes,declarations,nativeTokens,recipeTokens,hash] of lanes){
 it(`${lane} preserves the full native runtime stylesheet including every token, comment, value, priority and cascade byte`,async()=>{
  const original=await fs.readFile(`tests/fixtures/shared-${lane}-original.css`,'utf8');expect(createHash('sha256').update(original).digest('hex')).toBe(hash);expect(restoreSharedThemeBaseline(lane,await fs.readFile(output,'utf8'))).toBe(original);
  const inputPath=path.resolve(`css/${lane}.base.css`),source=await fs.readFile(inputPath,'utf8');expect(restoreSharedThemeBaseline(lane,(await compileSharedThemeStyles(lane,source,inputPath,process.cwd())).css)).toBe(original);
 });
 it(`${lane} owns all ordinary presentation while keeping native token and keyframe grammar explicit`,async()=>{
  const tree=postcss.parse(await fs.readFile(`css/${lane}.base.css`,'utf8'));let ordinary=0,native=0,owned=0,ownedVariables=0;
  tree.walkDecls(declaration=>{let recipe=false,special=false;for(let parent:postcss.Node|undefined=declaration.parent;parent;parent=parent.parent)if(parent.type==='atrule'&&'name'in parent&&typeof parent.name==='string'){if(parent.name==='utility')recipe=true;if(['keyframes','font-face','property','theme'].includes(parent.name)||parent.name.endsWith('keyframes'))special=true;}if(special)return;if(recipe){owned++;if(declaration.prop.startsWith('--'))ownedVariables++;}else if(declaration.prop.startsWith('--'))native++;else ordinary++;});
  expect(ordinary).toBe(0);expect(native).toBe(nativeTokens);expect(ownedVariables).toBe(recipeTokens);expect(owned).toBe(declarations);expect(sharedThemeStyleOwnership[lane].receivers).toHaveLength(recipes);expect(sharedThemeStyleOwnership[lane].declarationCount).toBe(declarations);
 });
 it(`${lane} builds deterministically at the existing root runtime URL and rejects stale bytes`,async()=>{
  const directory=path.resolve('.local-notes/shared-theme-tests');await fs.mkdir(directory,{recursive:true});const outputPath=path.join(directory,lane+'.css'),build=lane==='foundation'?buildFoundationStyles:buildExtraThemeStyles;
  try{await build({outputPath});expect(restoreSharedThemeBaseline(lane,await fs.readFile(outputPath,'utf8'))).toBe(await fs.readFile(`tests/fixtures/shared-${lane}-original.css`,'utf8'));await build({outputPath,check:true});await fs.appendFile(outputPath,'\n/* stale */');await expect(build({outputPath,check:true})).rejects.toThrow('CSS is stale');}finally{await fs.rm(outputPath,{force:true});}
 });
 it.each(['unknown-utility','foreign-declaration','duplicate-recipe'] as const)(`${lane} rejects %s before ordinary CSS can escape its declared owner`,async kind=>{
  const inputPath=path.resolve(`css/${lane}.base.css`),source=await fs.readFile(inputPath,'utf8'),row=sharedThemeStyleOwnership[lane].receivers[0]!,needle='@apply gb:'+row[0]+';';let changed=source;
  if(kind==='unknown-utility')changed=source.replace(needle,'@apply gb:unreviewed-foreign;');
  if(kind==='foreign-declaration')changed=source.replace(needle,needle+'color:red;');
  if(kind==='duplicate-recipe')changed=source+'\n@utility '+row[0]+' {color:red;}';
  expect(changed).not.toBe(source);await expect(compileSharedThemeStyles(lane,changed,inputPath,process.cwd())).rejects.toMatchObject({code:'ERR_ASSERTION'});
 });
}
