import {test,expect,type Page} from '@playwright/test';
const state=(p:Page,e:string)=>p.evaluate(e=>new Function('s',`return ${e}`)((window as unknown as {__spk:{sessionStore:{getState():unknown}}}).__spk.sessionStore.getState()),e);
async function open(page:Page){await page.goto('/?open=');await expect(page.getByTestId('tier-badge')).toHaveText('full',{timeout:20000});}
async function language(page:Page,value:string){await page.evaluate(value=>(window as unknown as {__spk:{settingsStore:{getState():{set(k:string,v:string):void}}}}).__spk.settingsStore.getState().set('language',value),value);}
test('Japanese and traditional Chinese update the new pages, and light theme is live',async({page})=>{
 await open(page);await language(page,'japanese');await expect(page.locator('html')).toHaveAttribute('lang','ja');
 await page.getByRole('button',{name:'ライブラリ',exact:true}).click();await expect(page.getByTestId('library-page')).toContainText('新規カタログ');
 await language(page,'traditionalChinese');await expect(page.locator('html')).toHaveAttribute('lang','zh-Hant');await expect(page.getByTestId('library-page')).toContainText('新建目錄');
 await page.evaluate(()=>(window as unknown as {__spk:{settingsStore:{getState():{set(k:string,v:string):void}}}}).__spk.settingsStore.getState().set('theme','light'));await expect(page.locator('html')).toHaveAttribute('data-theme','light');
 await language(page,'english');await expect(page.getByTestId('library-page')).toContainText('New catalog');
});
test('double exposure ratio, layer flips and global grade survive undo and reopening',async({page})=>{
 await open(page);await page.locator('.thumb').nth(1).click({modifiers:['Control']});await page.getByTestId('compose-button').click();await page.getByRole('menuitem',{name:'Double exposure',exact:true}).click();
 await expect.poll(()=>state(page,'s.pair?.kind')).toBe('doubleExposure');await expect(page.getByTestId('tier-badge')).toHaveText('full');
 const ratio=page.getByRole('textbox',{name:'Top exposure share value',exact:true});await ratio.fill('35');await ratio.press('Enter');await expect.poll(()=>state(page,'s.pair?.mix')).toBe(.35);
 await page.keyboard.press('Control+z');await expect.poll(()=>state(page,'s.pair?.mix')).toBe(.5);await page.keyboard.press('Control+Shift+z');
 await page.getByTestId('pair-layer-right').click();await page.getByRole('button',{name:'Flip Horizontally',exact:true}).click();await expect.poll(()=>state(page,'s.pair?.right?.geometry.flipH')).toBe(true);
 await page.getByRole('tab',{name:'Adjust',exact:true}).click();
 await page.getByRole('tab',{name:'Post-Dev',exact:true}).click();const exposure=page.getByTestId('adj-exposure').locator('input');await exposure.fill('.75');await exposure.press('Enter');
 await expect.poll(()=>state(page,'s.sidecar.adjustments.exposure')).toBe(.75);
 await page.locator('.thumb').first().click();await page.locator('.thumb').filter({hasText:'Double'}).click();await expect.poll(()=>state(page,'s.pair?.mix')).toBe(.35);await expect.poll(()=>state(page,'s.sidecar.adjustments.exposure')).toBe(.75);
});
test('export grid browses the frozen picked set without changing batch membership',async({page})=>{
 await open(page);await page.locator('.thumb').nth(1).click({modifiers:['Control']});const picked=await state(page,'s.picked');
 await page.getByTestId('export-button').click();const panel=page.getByTestId('export-page');await panel.getByRole('button',{name:'Grid',exact:true}).click();const grid=page.getByTestId('export-grid');await expect(grid.locator('button')).toHaveCount(2);await grid.locator('button').first().click();
 await expect.poll(()=>state(page,'s.selection')).toBe((picked as string[])[0]);expect(await state(page,'s.picked')).toEqual(picked);
 await panel.getByRole('button',{name:'Viewer',exact:true}).click();await expect(page.getByTestId('export-proof')).toBeVisible();await panel.getByRole('button',{name:'Next',exact:true}).click();await expect.poll(()=>state(page,'s.selection')).toBe((picked as string[])[1]);expect(await state(page,'s.picked')).toEqual(picked);
});
test('native-detail display patches stay aligned and never enter offscreen output',async({page})=>{
 await page.goto('/');const measured=await page.evaluate(async()=>{
  const rpath='/src/canvas/glRenderer.ts',gpath='/src/shared/geometry.ts',apath='/src/shared/adjustments.ts';const {GLRenderer}=await import(rpath),{GEOMETRY_DEFAULT}=await import(gpath),{ADJUSTMENTS_DEFAULT}=await import(apath);
  const canvas=document.createElement('canvas');canvas.width=8;canvas.height=4;const gl=canvas.getContext('webgl2')!;Object.defineProperty(gl,'drawingBufferStorage',{value:undefined});const renderer=new GLRenderer(canvas);
  const pixel=(w:number,h:number,r:number,g:number,b:number)=>{const data=new Uint8Array(w*h*4);for(let i=0;i<w*h;++i)data.set([r,g,b,255],i*4);return {width:w,height:h,data,format:'rgba8',colorSpace:'sRGB',processedGeometry:GEOMETRY_DEFAULT};};
  renderer.setImage(pixel(8,4,25,40,60));renderer.setDetail({image:pixel(4,4,230,40,15),region:[.5,0,.5,1]});
  const state={viewport:{width:8,height:4},offset:{x:0,y:0},outSize:{width:8,height:4},sourceSize:{width:8,height:4},display:GEOMETRY_DEFAULT,editingCrop:null,adjustments:ADJUSTMENTS_DEFAULT,compare:0,split:.5,surround:.18};
  const draw=(extra:object={})=>{renderer.draw({...state,...extra});const bytes=new Uint8Array(8*4*4);gl.readPixels(0,0,8,4,gl.RGBA,gl.UNSIGNED_BYTE,bytes);return Array.from(bytes);};
  const normal=draw(),flipped=draw({display:{...GEOMETRY_DEFAULT,flipH:true}}),offscreen=Array.from(renderer.renderOutput(state,8,4));renderer.setDetail(null);const cleared=draw();const error=gl.getError();gl.getExtension('WEBGL_lose_context')?.loseContext();return {normal,flipped,offscreen,cleared,error};
 });
 expect(measured.error).toBe(0);expect(measured.normal[0]).toBe(25);expect(measured.normal[7*4]).toBe(230);expect(measured.flipped[0]).toBe(230);expect(measured.flipped[7*4]).toBe(25);expect(measured.offscreen).toEqual(measured.cleared);
});
