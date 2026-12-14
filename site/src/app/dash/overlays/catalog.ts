import type { Code } from './model';
import type { Product } from './marketClient';

export interface Collection {
  id:string;
  name:string;
  description:string;
  creator:Product & {sellerId:string;revision:number};
}

// Piece types describe the event and export interfaces. A seller supplies
// the entire widget for each piece included in their listing.
export const parts = [
  {id:'alert',name:'Alerts'},
  {id:'screen',name:'Stream screen'},
  {id:'chat',name:'Chat'},
  {id:'latest',name:'Latest supporter'},
] as const;
export type Part = typeof parts[number];

export const installId = (set:Collection,part:Part) => set.id+'-v'+set.creator.revision+'-'+part.id;

export function makeDesign(set:Collection,part:Part):Code {
  const source = set.creator.sources?.[part.id];
  if (!source) throw Error('This version is missing its source files.');
  const {html,css,js,fields} = source;
  return {html,css,js,fields,values:{},name:set.name+' '+part.name,
    marketSource:true,marketId:installId(set,part),alerts:part.id==='alert'};
}
