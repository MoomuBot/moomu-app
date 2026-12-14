import { call } from '@/app/api';
import type { Collection, Part } from './catalog';
import type { Creative } from './creatorDesign';
import type { Code } from './model';

export type Source = Pick<Code,'html'|'css'|'js'|'fields'> & {format:'moomu'|'streamelements'};
export type Sources = Partial<Record<Part['id'],Source>>;

export interface Product {
  title:string;
  seller:string;
  description:string;
  parts:Part['id'][];
  priceCents:number;
  creative:Creative;
  sources?:Sources;
  // Public cards contain metadata only. Source is fetched on opening a set.
  codedParts?:Part['id'][];
  formats?:Partial<Record<Part['id'],Source['format']>>;
}
export interface Listing {
  id:string;
  revision:number;
  sellerId:string;
  product:Product;
  published:boolean;
  publishedPriceCents?:number|null;
  note:string;
  updatedAt:number;
  status:'draft'|'pending'|'changes'|'live'|'removed'|'archived';
}
export interface Studio {
  listings:Listing[];
  review:Listing[];
  operator:boolean;
  sellerId:string;
  checkout:'closed'|'test';
}
export interface Sale {
  id:string;
  title:string;
  priceCents:number;
  feeCents:number;
  createdAt:number;
  status:'paid'|'refunded'|'disputed';
}
// Test offers carry metadata only until a signed payment grants access.
export type Offer = Omit<Listing,'product'> & {product:Omit<Product,'creative'> & {creative?:Creative}};
export const market = <T>(op:string,body?:unknown) =>
  call<T>(body===undefined?'GET':'POST','/v1/marketplace/'+op,body);

export const money = (cents:number) => '$'+(cents/100).toFixed(2);
export function asCollection({id,sellerId,product,revision}:Pick<Listing,'id'|'sellerId'|'product'|'revision'>):Collection {
  return {id,name:product.title,colors:[product.creative.accent],description:product.description,creator:{...product,sellerId,revision}};
}

export const usage = 'One creator may edit and use these files on their own channels, including monetized streams. No resale or redistribution.';
