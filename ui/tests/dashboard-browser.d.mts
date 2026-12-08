import type {Browser,Page,Route} from 'playwright';

export declare function openDashboard(
  browser:Browser,
  device:string,
  width:number,
  height:number,
  apiHandler?:(route:Route)=>Promise<boolean>,
):Promise<Page>;
