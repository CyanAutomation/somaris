const statefulAttributes = new Set(['open']);
const identityAttributes = [
 'id',
 'data-action',
 'data-device-card',
 'data-setting',
 'data-mobile-blind-picker',
 'data-position-input',
 'data-position-graphic',
 'data-config-import-file',
] as const;

function identity(node:Node):string|null {
 if(node.nodeType!==1)return null;
 const element=node as Element;
 for(const name of identityAttributes){
  const value=element.getAttribute(name);
  if(value!==null)return `${name}:${value}`;
 }
 return null;
}

function compatible(current:Node|null,desired:Node):current is Node {
 if(!current||current.nodeType!==desired.nodeType)return false;
 if(current.nodeType!==1)return true;
 const currentElement=current as Element;
 const desiredElement=desired as Element;
 if(currentElement.tagName!==desiredElement.tagName)return false;
 const currentIdentity=identity(current);
 const desiredIdentity=identity(desired);
 return !currentIdentity&&!desiredIdentity||currentIdentity===desiredIdentity;
}

function copyAttributes(current:Element,desired:Element):void {
 const fileInput=current.tagName==='INPUT'&&(current as HTMLInputElement).type==='file';
 for(const attribute of [...current.attributes]){
  if(skipAttribute(attribute.name,fileInput))continue;
  if(!desired.hasAttribute(attribute.name))current.removeAttribute(attribute.name);
 }
 for(const attribute of [...desired.attributes]){
  if(skipAttribute(attribute.name,fileInput))continue;
  if(current.getAttribute(attribute.name)!==attribute.value)current.setAttribute(attribute.name,attribute.value);
 }
}
function skipAttribute(name:string,fileInput:boolean):boolean {
 return statefulAttributes.has(name)||(fileInput&&name==='value');
}

function syncChildren(current:Node&ParentNode,desired:Node&ParentNode,preservePositionId?:string|null):void {
 let cursor=current.firstChild;
 for(const desiredChild of [...desired.childNodes]){
  if(compatible(cursor,desiredChild)){
   syncNode(cursor,desiredChild,preservePositionId);
   cursor=cursor.nextSibling;
   continue;
  }
  const replacement=desiredChild.cloneNode(true);
  current.insertBefore(replacement,cursor);
 }
 while(cursor){
  const next=cursor.nextSibling;
  cursor.remove();
  cursor=next;
 }
}

type TextSelection={start:number|null;end:number|null;direction:SelectionDirection|null};
interface InputSnapshot {value:string|undefined;checked:boolean;selection:TextSelection|null}
interface LiveElementState {
 input?:InputSnapshot;
 textarea?:{value:string;selection:TextSelection|null};
 selectValue?:string;
 outputValue?:string;
 detailsOpen?:boolean;
 popoverOpen:boolean;
 positionPreview?:string|null;
 positionFillStyle?:string|null;
}

function supportsTextSelection(input:HTMLInputElement):boolean {
 return ['text','search','url','tel','password'].includes(input.type);
}

function selectionOf(element:HTMLInputElement|HTMLTextAreaElement):TextSelection {
 return {start:element.selectionStart,end:element.selectionEnd,direction:element.selectionDirection};
}

function captureInput(input:HTMLInputElement,active:boolean,preservePositionId?:string|null):InputSnapshot {
 const keepValue=input.type!=='range'||active||input.dataset.positionInput===preservePositionId;
 const keepSelection=active&&supportsTextSelection(input);
 return {
  value:keepValue&&input.type!=='file'?input.value:undefined,
  checked:input.checked,
  selection:keepSelection?selectionOf(input):null,
 };
}

function captureFormState(element:Element,active:boolean,preservePositionId:string|null|undefined,state:LiveElementState):void {
 switch(element.tagName){
  case 'INPUT':state.input=captureInput(element as HTMLInputElement,active,preservePositionId);break;
  case 'TEXTAREA':{
   const textarea=element as HTMLTextAreaElement;
   state.textarea={value:textarea.value,selection:active?selectionOf(textarea):null};
   break;
  }
  case 'SELECT':state.selectValue=(element as HTMLSelectElement).value;break;
  case 'OUTPUT':
   if((element as HTMLOutputElement).dataset.positionOutput===preservePositionId)state.outputValue=(element as HTMLOutputElement).value;
   break;
 }
}

function capturePositionPreview(element:Element,preservePositionId:string|null|undefined,state:LiveElementState):void {
 if(element.getAttribute('data-position-graphic')!==preservePositionId)return;
 state.positionPreview=element.getAttribute('data-preview');
 state.positionFillStyle=element.querySelector<HTMLElement>('.blind-art__fill')?.getAttribute('style');
}

function captureElementState(element:Element,preservePositionId?:string|null):LiveElementState {
 const active=element.ownerDocument.activeElement===element;
 const state:LiveElementState={popoverOpen:element.hasAttribute('popover')&&element.matches(':popover-open')};
 captureFormState(element,active,preservePositionId,state);
 if(element.tagName==='DETAILS')state.detailsOpen=(element as HTMLDetailsElement).open;
 capturePositionPreview(element,preservePositionId,state);
 return state;
}

function restoreSelection(element:HTMLInputElement|HTMLTextAreaElement,selection:TextSelection|null):void {
 if(!selection)return;
 const length=element.value.length;
 element.setSelectionRange(Math.min(selection.start??length,length),Math.min(selection.end??length,length),selection.direction??undefined);
}

function restoreInput(input:HTMLInputElement,desired:HTMLInputElement,snapshot:InputSnapshot):void {
 if(input.type!=='file'){
  const value=snapshot.value??desired.value;
  if(input.value!==value)input.value=value;
 }
 input.checked=snapshot.checked;
 restoreSelection(input,snapshot.selection);
}

function restoreTextarea(textarea:HTMLTextAreaElement,snapshot:{value:string;selection:TextSelection|null}):void {
 textarea.value=snapshot.value;
 restoreSelection(textarea,snapshot.selection);
}

function restoreSelectValue(select:HTMLSelectElement,state:LiveElementState):void {
 if(state.selectValue!==undefined&&[...select.options].some(option=>option.value===state.selectValue))select.value=state.selectValue;
}
function restoreLiveFormState(current:Element,desired:Element,state:LiveElementState):void {
 switch(current.tagName){
  case 'INPUT':
   if(desired.tagName==='INPUT'&&state.input)restoreInput(current as HTMLInputElement,desired as HTMLInputElement,state.input);
   break;
  case 'TEXTAREA':if(state.textarea)restoreTextarea(current as HTMLTextAreaElement,state.textarea);break;
  case 'SELECT':restoreSelectValue(current as HTMLSelectElement,state);break;
  case 'OUTPUT':if(state.outputValue!==undefined)(current as HTMLOutputElement).value=state.outputValue;break;
 }
}
function restorePositionPreview(current:Element,state:LiveElementState):void {
 if(state.positionPreview===undefined)return;
 if(state.positionPreview===null)current.removeAttribute('data-preview');
 else current.setAttribute('data-preview',state.positionPreview);
 const fill=current.querySelector<HTMLElement>('.blind-art__fill');
 if(fill&&state.positionFillStyle!==undefined&&state.positionFillStyle!==null)fill.setAttribute('style',state.positionFillStyle);
}
function restoreDisclosureState(current:Element,state:LiveElementState):void {
 if(state.detailsOpen!==undefined)(current as HTMLDetailsElement).open=state.detailsOpen;
 if(!state.popoverOpen||!current.hasAttribute('popover')||current.matches(':popover-open'))return;
 try{(current as HTMLElement & {showPopover?:()=>void}).showPopover?.();}catch{/* A disconnected or unsupported popover stays closed. */}
}
function restoreLiveElementState(current:Element,desired:Element,state:LiveElementState):void {
 restoreLiveFormState(current,desired,state);
 restorePositionPreview(current,state);
 restoreDisclosureState(current,state);
}

function syncNode(current:Node,desired:Node,preservePositionId?:string|null):void {
 if(current.nodeType===3){
  if(current.nodeValue!==desired.nodeValue)current.nodeValue=desired.nodeValue;
  return;
 }
 if(current.nodeType!==1||desired.nodeType!==1)return;
 const currentElement=current as Element;
 const desiredElement=desired as Element;
 const state=captureElementState(currentElement,preservePositionId);
 copyAttributes(currentElement,desiredElement);
 syncChildren(currentElement as Element&ParentNode,desiredElement as Element&ParentNode,preservePositionId);
 restoreLiveElementState(currentElement,desiredElement,state);
}

/** Update rendered markup while keeping matching controls and their live state. */
export function reconcileMarkup(target:Element,markup:string,options:{preservePositionId?:string|null}={}):void {
 const template=target.ownerDocument.createElement('template');
 template.innerHTML=markup;
 syncChildren(target as Element&ParentNode,template.content,options.preservePositionId);
}
