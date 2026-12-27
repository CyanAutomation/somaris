import {readFile} from 'node:fs/promises';
import {devices} from 'playwright';
import {buildBatchScopePreview} from '../batch-scope.mjs';

const origin='http://somaris.test';
const now=new Date().toISOString();
const blinds=[
  ['main','Living Room','Living Room — Main Window',75],
  ['side','Living Room','Living Room — Side Window',50],
  ['bed','Bedroom','Bedroom — Blackout Blind',100],
  ['study','Study','Study — A longer desk window blind name',25],
].map(([id,room,label,position])=>({
  enrollment:{id,logical_id:id,room,label,is_simulated:true},
  availability:'ready',
  last_seen_at:now,
  position:{current_closed_percent:position},
  position_freshness:'fresh',
  position_observed_at:now,
  capabilities:{set_position:true},
}));

const fixtures=new Map([
  ['GET /api/v1/demo',{demo_mode:true}],
  ['POST /api/demo/session',{demo_mode:true}],
  ['GET /api/control/v1/devices',blinds],
  ['GET /api/v1/devices',blinds.map(({enrollment})=>({...enrollment,freshness:'fresh',last_seen_at:now}))],
  ['GET /api/v1/diagnostics',{demo_mode:true,simulator_ready:true}],
  ['GET /api/dev/simulators',[]],
  ['GET /api/control/v1/audit-log',[]],
  ['GET /api/control/v1/rooms',[]],
]);
const contentTypes={html:'text/html',css:'text/css',mjs:'text/javascript'};

export function batchPreviewForDevices(action,devices,roomId){
  const scope=buildBatchScopePreview({action,devices:roomId?devices.filter(device=>device.enrollment.room_id===roomId):devices,roomId});
  return {action,room_id:roomId||null,targets:scope.targetIds,ready_targets:scope.expectedReadyIds,
    skipped:scope.excluded,labels:Object.fromEntries(devices.map(device=>[device.enrollment.id,device.enrollment.label||'Blind']))};
}

/**
 * @param {import('playwright').Browser} browser
 * @param {string} device
 * @param {number} width
 * @param {number} height
 * @param {((route:import('playwright').Route)=>Promise<boolean>) & {onRequest?: (request:{method:string;url:string})=>void}} [apiHandler]
 */
export async function openDashboard(browser,device,width,height,apiHandler){
  const {defaultBrowserType:_browserType,...preset}=devices[device];
  const viewport={width,height};
  const page=await browser.newPage({...preset,viewport,screen:viewport,serviceWorkers:'block'});
  try{
    page.on('request',request=>apiHandler?.onRequest?.({method:request.method(),url:request.url()}));
    await page.route('**/*',async route=>{
      const request=route.request();
      const url=new URL(request.url());
      if(url.origin!==origin)return route.abort();
      if(apiHandler&&await apiHandler(route))return;
      const key=`${request.method()} ${url.pathname}`;
      if(key==='POST /api/control/v1/batches/preview'){
        const body=request.postDataJSON();
        return route.fulfill({json:{data:batchPreviewForDevices(body.action,blinds,body.room_id)}});
      }
      if(fixtures.has(key))return route.fulfill({json:{data:fixtures.get(key)}});
      if(request.method()!=='GET')return route.abort();
      const pathname=url.pathname==='/'?'index.html':/^\/ui\/([a-z0-9.-]+)$/.exec(url.pathname)?.[1];
      const contentType=pathname&&contentTypes[pathname.split('.').at(-1)];
      if(!contentType)return route.fulfill({status:404,body:''});
      const body=await readFile(new URL(`../${pathname}`,import.meta.url));
      return route.fulfill({body,contentType});
    });
    await page.goto(origin);
    await page.locator('[data-device-card]').first().waitFor({state:'visible'});
    return page;
  }catch(error){
    await page.close();
    throw error;
  }
}
