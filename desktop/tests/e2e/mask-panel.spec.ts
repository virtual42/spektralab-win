import { expect, test, type Page } from '@playwright/test';

async function masks(page: Page) {
  await page.goto('/?open=');
  await expect(page.getByTestId('tier-badge')).toHaveText('full', {timeout:20000});
  await page.evaluate(() => {
    const app = (window as unknown as {__spk:{settingsStore:{getState():{set(k:string,v:string):void}}}}).__spk;
    app.settingsStore.getState().set('language','simplifiedChinese');
  });
  await page.getByRole('tab',{name:'蒙版',exact:true}).click();
  return page.locator('[data-section^="masks-"]:visible');
}

test('Chinese mask tools use a creation view and contextual commands at a narrow width', async ({page}) => {
  await page.setViewportSize({width:1080,height:740});
  const panel = await masks(page);
  await expect(page.getByTestId('right-rail').getByTestId('histogram')).toHaveCount(0);
  const histogram=page.getByTestId('histogram-toggle');
  await expect(histogram).toHaveAttribute('aria-expanded','false');
  await histogram.click();
  await expect(page.locator('.histogram-drawer').getByTestId('histogram')).toBeVisible();
  await histogram.click();
  await panel.getByRole('button',{name:'＋ 新建蒙版',exact:true}).click();
  for (const name of ['主体','天空','背景']) await expect(panel.getByRole('button',{name,exact:true})).toBeVisible();
  await panel.getByRole('button',{name:'画笔',exact:true}).click();
  const box=(await page.getByTestId('canvas').boundingBox())!;
  await page.mouse.click(box.x+box.width*.48,box.y+box.height*.47);
  await expect(panel.getByRole('button',{name:'添加',exact:true})).toBeVisible();
  await expect(panel.getByRole('button',{name:'复制图层',exact:true})).toHaveCount(0);
  await panel.getByRole('button',{name:'蒙版操作',exact:true}).click();
  await expect(page.getByRole('menuitem',{name:'复制图层',exact:true})).toBeVisible();
  await page.keyboard.press('Escape');
  for (const width of [244,286,360]) {
    await panel.evaluate((el,width)=>{el.style.width=width+'px';el.style.maxWidth='none';},width);
    const spills=await panel.evaluate(el=>[...el.querySelectorAll<HTMLElement>('.mask-organizer button, .mask-organizer input, .mask-inspector summary')].filter(b=>{
      if(!b.getClientRects().length||getComputedStyle(b).display==='none')return false;
      const box=b.getBoundingClientRect(),root=el.getBoundingClientRect();
      if(box.width>1&&(box.right>root.right+1||box.left<root.left-1)) return true;
      return [b,...b.querySelectorAll<HTMLElement>('span')].flatMap(n=>[...n.childNodes]).filter(n=>n.nodeType===Node.TEXT_NODE&&n.textContent?.trim()).some(n=>{
        const r=document.createRange();r.selectNodeContents(n);const t=r.getBoundingClientRect();
        return t.height>0 && (t.bottom>box.bottom+1||t.top<box.top-1);
      });
    }).map(b=>b.getAttribute('aria-label')||b.textContent));
    expect(spills).toEqual([]);
  }
  await panel.getByRole('button',{name:'浮动蒙版列表'}).click();
  await expect(page.getByRole('dialog',{name:'蒙版列表'})).toBeVisible();
  await expect(panel.getByRole('slider',{name:'曝光',exact:true})).toBeVisible();
  const list=page.getByRole('dialog',{name:'蒙版列表'});
  await list.locator('.mask-item.layer .mask-item-name').focus();await page.keyboard.press('ArrowRight');
  await expect(list.locator('.mask-item.component .mask-item-name')).toBeFocused();
  await page.keyboard.press('F2');await list.getByLabel('新名称').fill('修整天空边界');await list.getByLabel('新名称').press('Enter');
  await expect(list.locator('.mask-item.component .mask-item-name')).toContainText('修整天空边界');
  await list.getByRole('button',{name:'添加',exact:true}).click();
  await expect(panel.getByRole('button',{name:'天空',exact:true})).toBeVisible();
  await expect(list.getByRole('button',{name:'天空',exact:true})).toHaveCount(0);
});

test('choosing People starts recognition and shows the no-people state for a non-person detection', async ({page})=>{
  const panel=await masks(page);
  await page.evaluate(async()=>{
    const url='/src/host/client.ts';
    const service=(await import(url)).host();
    service.segmentSource=async()=>({model:'fixture',instances:[{classId:3,score:.98,bounds:[0,0,1,1],raster:{width:1,height:1,values:[255]}}]});
    const app=(window as unknown as {__spk:{sessionStore:{getState():{hello:{methods:string[]}};setState(s:unknown):void}}}).__spk;
    const hello=app.sessionStore.getState().hello;
    app.sessionStore.setState({hello:{...hello,methods:[...new Set([...hello.methods,'segment_source'])]}});
  });
  await panel.getByRole('button',{name:'＋ 新建蒙版',exact:true}).click();
  await panel.getByRole('button',{name:'人物',exact:true}).click();
  await expect(panel.getByRole('status')).toContainText('未找到人物');
  await expect(panel.getByRole('button',{name:'创建蒙版',exact:true})).toHaveCount(0);
});

test('the People picker sends the chosen left-to-right identity to the part model',async({page})=>{
  const panel=await masks(page);
  await page.evaluate(async()=>{
    const url='/src/host/client.ts',service=(await import(url)).host();
    const hit=(classId:number,left:number)=>({classId,score:.95,bounds:[left,.1,left+.2,.8],raster:{width:1,height:1,values:[255]}});
    service.segmentSource=async()=>({instances:[hit(1,.7),hit(3,.3),hit(1,.1)]});
    service.smartMask=async(_sid:string,recipe:{target:string;person:number})=>{
      if(recipe.target!=='hair'||recipe.person!==1)throw Error('Unexpected person or model');
      return {width:2,height:1,bytes:'AP8=',origin:'part-fixture'};
    };
    const app=(window as unknown as {__spk:{sessionStore:{getState():{hello:{methods:string[]}};setState(s:unknown):void}}}).__spk;
    const hello=app.sessionStore.getState().hello;
    app.sessionStore.setState({hello:{...hello,methods:[...hello.methods,'segment_source']}});
  });
  await panel.getByRole('button',{name:'人物',exact:true}).click();
  const person=(n:number)=>panel.getByRole('checkbox',{name:'人物 '+n,exact:true});
  await expect(person(1)).toBeChecked();await expect(person(2)).not.toBeChecked();
  await person(1).uncheck();await person(2).check();
  await panel.getByRole('checkbox',{name:'头发',exact:true}).check();
  await panel.getByRole('button',{name:'创建蒙版',exact:true}).click();
  await expect(panel.locator('.mask-item.layer .mask-item-name')).toHaveText('人物 2 · 头发');
  const canvas=(await page.getByTestId('canvas').boundingBox())!;
  await page.mouse.click(canvas.x+canvas.width*.5,canvas.y+canvas.height*.5);
  await expect(panel.locator('.mask-item.component')).toHaveCount(1);
});

test('leaving a running detector cancels it and ignores a late result',async({page})=>{
  const panel=await masks(page);
  await page.evaluate(async()=>{
    const url='/src/host/client.ts',service=(await import(url)).host();
    const w=window as unknown as {complete?:()=>void;cancelled?:string;__spk:{sessionStore:{getState():{hello:{methods:string[]}};setState(s:unknown):void}}};
    service.segmentSource=()=>new Promise(resolve=>{w.complete=()=>resolve({instances:[{classId:1,bounds:[0,0,1,1],raster:{width:1,height:1,values:[255]}}]});});
    service.cancel=async(_sid:string,id:string)=>{w.cancelled=id;};
    const hello=w.__spk.sessionStore.getState().hello;
    w.__spk.sessionStore.setState({hello:{...hello,methods:[...hello.methods,'segment_source']}});
  });
  await panel.getByRole('button',{name:'主体',exact:true}).click();
  await expect(panel.getByRole('status')).toContainText('正在准备识别图');
  await expect.poll(()=>page.evaluate(()=>typeof (window as unknown as {complete?:unknown}).complete)).toBe('function');
  await panel.getByRole('button',{name:'选区工具'}).click();
  await page.evaluate(()=>{const w=window as unknown as {cancelled?:string;complete?:()=>void};if(!w.cancelled||!w.complete)throw Error('Recognition was not cancelled');w.complete();});
  await panel.getByRole('button',{name:'取消',exact:true}).click();
  await expect(panel.locator('.mask-item.layer')).toHaveCount(0);
});

test('every global and mask group has a fitting menu and a persistent eye, separate from holding to compare',async({page})=>{
  const panel=await masks(page);
  await page.evaluate(()=>{const s=(window as unknown as {__spk:{settingsStore:{getState():{set(k:string,v:number):void}}}}).__spk.settingsStore.getState();s.set('rightWidth',280);s.set('interfaceScale',130);});
  const add=async()=>{
    await panel.getByRole('button',{name:'＋ 新建蒙版',exact:true}).click();
    await panel.getByRole('button',{name:'画笔',exact:true}).click();
    const box=(await page.getByTestId('canvas').boundingBox())!;
    await page.mouse.click(box.x+box.width*.48,box.y+box.height*.48);
  };
  const verify=async(n:number)=>{
    const groups=page.locator('.adjustment-group:visible');await expect(groups).toHaveCount(n);
    for(const group of await groups.all()){
      await group.getByRole('button',{name:/选项$/}).click();
      const menu=page.getByRole('menu');await expect(menu).toBeVisible();
      const fits=await menu.evaluate(el=>[...el.querySelectorAll('[role^=menuitem]')].every(item=>{
        const range=document.createRange();range.selectNodeContents(item);
        const r=item.getBoundingClientRect(),text=range.getBoundingClientRect();
        return range.getClientRects().length===1&&text.left>=r.left-1&&text.right<=r.right+1&&r.right<=innerWidth+1;
      }));expect(fits).toBe(true);await page.keyboard.press('Escape');
      const eye=group.locator('.group-eye');await eye.click();await expect(eye).toHaveAttribute('aria-pressed','false');
      await eye.focus();await page.keyboard.press('Space');await expect(eye).toHaveAttribute('aria-pressed','true');
    }
  };
  await add();await verify(3);
  await page.getByRole('tab',{name:'显影后',exact:true}).click();await add();await verify(7);
  await page.getByRole('tab',{name:'调整',exact:true}).click();
  await page.getByRole('tab',{name:'显影后',exact:true}).click();await verify(7);
});

test('pen lifts stay in one selected brush and each stroke can be undone in either stage',async({page})=>{
  const panel=await masks(page);
  for(const stage of ['显影前','显影后']){
    await page.getByRole('tab',{name:stage,exact:true}).click();
    await panel.getByRole('button',{name:'＋ 新建蒙版',exact:true}).click();
    await panel.getByRole('button',{name:'画笔',exact:true}).click();
    const box=(await page.getByTestId('canvas').boundingBox())!;
    const paint=(x:number)=>page.mouse.click(box.x+box.width*x,box.y+box.height*.5);
    const strokes=()=>page.evaluate(stage=>{
      const store=(window as unknown as {__spk:{sessionStore:{getState():{sidecar:{
        params:{sceneMasks:{parts:{additionalStrokes?:{erase?:boolean}[]}[]}[]};
        adjustments:{masks:{parts:{additionalStrokes?:{erase?:boolean}[]}[]}[]};
      }}}}}).__spk.sessionStore.getState().sidecar;
      return (stage==='显影前'?store.params.sceneMasks:store.adjustments.masks)[0]?.parts[0]?.additionalStrokes?.map(s=>!!s.erase)??[];
    },stage);
    await paint(.45);await paint(.5);await paint(.55);
    await expect.poll(strokes).toEqual([false,false]);await expect(panel.locator('.mask-item.component')).toHaveCount(1);
    await panel.getByRole('button',{name:'擦除',exact:true}).click();await paint(.55);
    await expect.poll(strokes).toEqual([false,false,true]);
    await page.keyboard.press('Control+z');await expect.poll(strokes).toEqual([false,false]);
    await page.keyboard.press('Control+Shift+z');await expect.poll(strokes).toEqual([false,false,true]);
    await panel.getByRole('button',{name:'添加',exact:true}).click();
    await panel.getByRole('button',{name:'画笔',exact:true}).click();await paint(.51);
    await expect(panel.locator('.mask-item.component')).toHaveCount(2);
    await panel.locator('.mask-item.component .mask-item-name').first().click();await paint(.48);
    await expect.poll(strokes).toEqual([false,false,true,false]);
  }
});
