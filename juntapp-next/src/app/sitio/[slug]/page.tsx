import { permanentRedirect } from 'next/navigation';

export default async function LegacyWebsite({params,searchParams}:{
  params:Promise<{slug:string}>;searchParams:Promise<Record<string,string|string[]|undefined>>;
}){
  const [{slug},query]=await Promise.all([params,searchParams]);
  const forwarded=new URLSearchParams();
  for(const [key,value] of Object.entries(query)){
    if(Array.isArray(value)) for(const item of value)forwarded.append(key,item);
    else if(value!==undefined)forwarded.set(key,value);
  }
  permanentRedirect('/junta/'+encodeURIComponent(slug)+(forwarded.size?'?'+forwarded.toString():''));
}
