import {after,before,test} from 'node:test';
import assert from 'node:assert/strict';
import {chromium,type Browser,type Route} from 'playwright';
import {openDashboard} from './dashboard-browser.mjs';

let browser:Browser;
before(async()=>{browser=await chromium.launch({headless:true,...(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH?{executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH}:{})});});
after(async()=>{await browser?.close();});

test('restoring a batch requires a reviewed, current position scope',async()=>{
 const submissions:Record<string,unknown>[]=[];
 let checks=0;
 const ids=['bed','main','side','study'];
 const handle=async(route:Route):Promise<boolean>=>{
  const request=route.request();
  const path=new URL(request.url()).pathname;
  if(request.method()!=='POST')return false;
  if(path==='/api/control/v1/batches/preview'&&request.postDataJSON().action==='set_position'){
   checks++;
   const skipped=checks>=2?[{id:'bed',label:'Bedroom',reason:'stale'}]:[];
   await route.fulfill({json:{data:{action:'set_position',targets:ids,ready_targets:ids.filter(id=>!skipped.some(item=>item.id===id)),skipped,labels:{}}}});
   return true;
  }
  if(path==='/api/control/v1/batches'){
   const body=request.postDataJSON() as Record<string,unknown>;
   submissions.push(body);
   await route.fulfill({json:{data:{id:`batch-${submissions.length}`,action:body.action,status:'completed',target_count:ids.length,
    acknowledged_count:ids.length,targets:ids.map(id=>({managed_device_id:id,status:'write_acknowledged'}))}}});
   return true;
  }
  return false;
 };
 const page=await openDashboard(browser,'Desktop Chrome',1280,900,handle);
 try{
  await page.getByRole('button',{name:/Open all blinds/}).click();
  await page.getByRole('button',{name:'Open all',exact:true}).click();
  await page.getByRole('button',{name:'Review all blinds targets'}).click();
  const dialog=page.getByRole('dialog',{name:'Restore previous targets'});
  await dialog.waitFor();
  await dialog.getByRole('button',{name:'Restore 4 targets'}).click();
  await dialog.getByText(/Availability changed/).waitFor();
  assert.equal(submissions.length,1);
  await dialog.getByRole('button',{name:'Restore 3 targets'}).click();
  await dialog.waitFor({state:'hidden'});
  assert.equal(submissions.length,2);
  assert.equal(submissions[1].action,'set_position');
  assert.deepEqual(submissions[1].expected_ready_targets,['main','side','study']);
  assert.deepEqual(submissions[1].positions_closed_percent,{main:75,side:50,bed:100,study:25});
 }finally{await page.close();}
});
