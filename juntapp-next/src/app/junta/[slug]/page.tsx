import type { Metadata } from 'next';
import { cache } from 'react';
import { notFound } from 'next/navigation';
import WebsiteRenderer, { type PortalEntry } from '@/components/website/WebsiteRenderer';
import { assessCommunityIndexability } from '@/lib/seo/community-indexability';
import { publicMetadata } from '@/lib/seo/metadata';
import { COMMUNITY_SITE_INDEXING_ENABLED } from '@/lib/seo/site';
import { createClient } from '@/lib/supabase/server';
import { guestSandboxFor } from '@/lib/guest-mp';
import { qrDemoEnabled } from '@/lib/junta-v2';
import { normalizeWebsiteContent, normalizeWebsiteTheme, type WebsiteContent, type WebsiteTemplate, type WebsiteTheme } from '@/lib/website';
import './portal.css';

type PublicWebsite = {
  name: string; template: WebsiteTemplate; content: Partial<WebsiteContent> | null;
  theme: Partial<WebsiteTheme> | null; logo_url?: string; hero_image_url?: string; gallery?: string[];
};

const loadPublicWebsite = cache(async (slug: string) => {
  if(!/^[a-z0-9-]{1,120}$/.test(slug))return null;
  const supabase=await createClient();
  const {data,error}=await supabase.rpc('get_public_website',{p_slug:slug});
  if(error)throw new Error('No fue posible cargar el sitio de la comunidad.');
  return data as PublicWebsite|null;
});

export async function generateMetadata({params}:{params:Promise<{slug:string}>}):Promise<Metadata>{
  const {slug}=await params;
  const page=await loadPublicWebsite(slug);
  if(!page)return {robots:{index:false,follow:false}};
  const content=normalizeWebsiteContent(page.content);
  const index=COMMUNITY_SITE_INDEXING_ENABLED&&assessCommunityIndexability({name:page.name,content}).indexable;
  return publicMetadata({path:'/junta/'+slug,title:page.name,description:content.about.slice(0,160),absoluteTitle:true,index,follow:true});
}

export default async function PortalPage({params}:{params:Promise<{slug:string}>}){
  const {slug}=await params;
  const page=await loadPublicWebsite(slug);
  if(!page)notFound();
  const client=await createClient();
  const [content,documents,sandbox]=await Promise.all([
    client.rpc('portal_public_entries',{p_slug:slug}),
    client.rpc('office_public_documents',{p_slug:slug}),
    guestSandboxFor(slug),
  ]);
  if(content.error)throw new Error('No pudimos cargar las publicaciones de la junta.');
  const entries=[...(content.data??[]) as PortalEntry[],...(documents.data??[]).map((doc:{id:string;title:string;category:string}):PortalEntry=>({
    id:doc.id,title:doc.title,kind:'transparency',body:doc.category,event_on:null,has_file:true,
    file_url:'/api/gestion/archivo/'+doc.id+'?portal='+encodeURIComponent(slug),
  }))];
  return <WebsiteRenderer name={page.name} template={page.template}
    content={normalizeWebsiteContent(page.content)} theme={normalizeWebsiteTheme(page.theme)}
    logo={page.logo_url} hero={page.hero_image_url} gallery={page.gallery??[]}
    portal={{entries,paymentUrl:qrDemoEnabled()||sandbox?'/junta/'+slug+'/pagar':null}} />;
}
