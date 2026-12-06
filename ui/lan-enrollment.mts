export const SHELLY_LAN_DRIVERS = [
  {
    id:'shelly_cover',
    label:'Shelly 2 / 2PM · Cover profile',
    componentHint:'Use the Cover component ID provided by the Shelly device.',
    maxComponentId:null,
  },
  {
    id:'shelly_rgbw_pm_light',
    label:'Shelly Plus RGBW PM · light profile',
    componentHint:'Choose a Light output from 0 to 3, configured in light profile.',
    maxComponentId:3,
  },
] as const;

export type ShellyDriverId = typeof SHELLY_LAN_DRIVERS[number]['id'];

export interface ShellyDriverConfig {
  base_url:string;
  component_id:number;
}

export function parseShellyOrigin(value:string):{origin?:string;error?:string}{
  let url:URL;
  try{
    url=new URL(value.trim());
  }catch{
    return {error:'Enter a complete HTTP or HTTPS IP address, such as http://192.168.1.20.'};
  }
  const host=url.hostname;
  const isIpv4=host.split('.').length===4&&host.split('.').every(part=>/^\d{1,3}$/.test(part)&&Number(part)<=255);
  const isIpv6=host.startsWith('[')&&host.endsWith(']');
  if(!['http:','https:'].includes(url.protocol)||(!isIpv4&&!isIpv6)||url.username||url.password||url.pathname!=='/'||url.search||url.hash){
    return {error:'Enter a bare HTTP(S) IP origin without a path or credentials.'};
  }
  return {origin:url.origin};
}

export function validateShellyComponentId(driverId:ShellyDriverId,value:string):string{
  const raw=value.trim();
  if(!/^\d+$/.test(raw))return 'Enter a whole-number component ID.';
  const componentId=Number(raw);
  if(!Number.isSafeInteger(componentId)||componentId<0||componentId>4_294_967_295){
    return 'Component ID must be between 0 and 4294967295.';
  }
  if(driverId==='shelly_rgbw_pm_light'&&componentId>3){
    return 'The RGBW PM light profile supports component IDs 0 to 3.';
  }
  return '';
}
