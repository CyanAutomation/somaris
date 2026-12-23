interface RefreshRenderGuard {
 dragging?:boolean;
 focusedTag?:string;
 confirmationOpen?:boolean;
 documentHidden?:boolean;
}

export function shouldDeferRefreshRender({dragging=false,focusedTag='',confirmationOpen=false,documentHidden=false}:RefreshRenderGuard={}):boolean {
 return documentHidden||dragging||confirmationOpen||['INPUT','SELECT','TEXTAREA'].includes(focusedTag.toUpperCase());
}

export function scrollPositionAfterRender({settingsRoute,routeChanged,scrollY}:{settingsRoute:boolean;routeChanged:boolean;scrollY:number}):number {
 return settingsRoute&&routeChanged?0:scrollY;
}

function disclosureKeys(root:ParentNode):Array<{element:HTMLDetailsElement;key:string}> {
 const counts=new Map<string,number>();
 return [...root.querySelectorAll<HTMLDetailsElement>('details')].map((element,index)=>{
  const explicit=element.dataset.preserveOpen||element.id;
  const label=element.querySelector('summary')?.textContent?.trim().replace(/\s+/g,' ')||`details-${index}`;
  const count=counts.get(label)||0;
  counts.set(label,count+1);
  return {element,key:explicit?`explicit:${explicit}`:`label:${label}:${count}`};
 });
}

export function captureOpenDisclosures(root:ParentNode):string[] {
 return disclosureKeys(root).filter(item=>item.element.hasAttribute('open')).map(item=>item.key);
}

export function restoreOpenDisclosures(root:ParentNode,openKeys:readonly string[]):void {
 const open=new Set(openKeys);
 for(const item of disclosureKeys(root)){
  if(open.has(item.key))item.element.setAttribute('open','');
  else item.element.removeAttribute('open');
 }
}
