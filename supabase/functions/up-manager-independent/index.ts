import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import {createClient} from "npm:@supabase/supabase-js@2.56.1";
import {createRemoteJWKSet,jwtVerify} from "npm:jose@5.9.6";

// STAGING ONLY: for future independent UP Supabase. No store database calls.
// Browser never receives service_role, bridge secrets or unfiltered locations.
const project=Deno.env.get("UP_FIREBASE_PROJECT_ID")||"rodrigues-d6566";
const jwks=createRemoteJWKSet(new URL("https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com"));
const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const txt=(v:unknown)=>String(v??"").trim();
const obj=(v:unknown):Record<string,any>=>v&&typeof v==="object"&&!Array.isArray(v)?v as Record<string,any>:{};
const money=(v:unknown)=>{const n=Number(v);return Number.isFinite(n)?n:NaN};
const allow=(role:string,roles:string[])=>roles.includes(role);
function cors(origin:string){
 return {"Access-Control-Allow-Origin":origin,"Access-Control-Allow-Methods":"POST, OPTIONS",
 "Access-Control-Allow-Headers":"authorization,content-type,apikey",
 "Access-Control-Max-Age":"3600","Vary":"Origin","Cache-Control":"no-store","Content-Type":"application/json; charset=utf-8"};
}
function reply(origin:string,data:Record<string,unknown>,status=200){
 return new Response(JSON.stringify(data),{status,headers:cors(origin)});
}
function fail(origin:string,status:number,error:string){
 return reply(origin,{ok:false,error},status);
}
function id(v:unknown){const x=txt(v);if(!uuid.test(x))throw Error("invalid_uuid");return x;}
function authorizeRole(role:string,allowed:string[]){
 if(!allow(role,allowed))throw Error("insufficient_permissions");
}
const privateRoles=["OWNER","ADMIN"];
const operatingRoles=["OWNER","ADMIN","DISPATCHER"];
const readingRoles=["OWNER","ADMIN","DISPATCHER","VIEWER"];
const maxPayload=12288;
Deno.serve(async req=>{
 const origin=txt(req.headers.get("origin"));
 const hosts=(Deno.env.get("UP_MANAGER_ALLOWED_ORIGINS")||"").split(",").map(x=>x.trim()).filter(Boolean);
 if(!hosts.includes("https://appassets.androidplatform.net"))hosts.push("https://appassets.androidplatform.net");
 // Site web oficial do UP Gestor; requer Firebase JWT e papel de gestor no banco independente.
 for(const allowed of ["https://upgestor-rac.web.app","https://upgestor-rac.firebaseapp.com","https://rodrigues-logistica.netlify.app","https://upgestor-rac.netlify.app","https://rodrigueslogistica.web.app","https://gkwmqwtktedarodvqqtn.supabase.co"])
  if(!hosts.includes(allowed))hosts.push(allowed);
 if(!hosts.length||!origin||!hosts.includes(origin))return fail(origin,403,"origin_not_allowed");
 if(req.method==="OPTIONS")return new Response(null,{status:204,headers:cors(origin)});
 if(req.method!=="POST")return fail(origin,405,"method_not_allowed");
 
 const url=Deno.env.get("SUPABASE_URL"),key=Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
 if(!url||!key)return fail(origin,503,"service_not_configured");
 const token=txt(req.headers.get("authorization")).replace(/^Bearer\s+/i,"");
 if(!token)return fail(origin,401,"firebase_token_required");
 let uid:string;
 try{
  const verified=await jwtVerify(token,jwks,{
   algorithms:["RS256"],audience:project,
   issuer:"https://securetoken.google.com/"+project,clockTolerance:5
  });
  uid=txt(verified.payload.sub);if(!uid)throw Error("invalid_uid");
 }catch{return fail(origin,401,"invalid_firebase_token")}
 const db=createClient(url,key,{auth:{persistSession:false,autoRefreshToken:false}});
 try{
  // Role must be read from a server-managed allow-list. NEVER trust the JWT
  // user_metadata, request role or any browser-supplied manager identifier.
  const actor=await db.from("up_manager_users").select("firebase_uid,display_name,role,active")
   .eq("firebase_uid",uid).maybeSingle();
  if(actor.error)throw actor.error;
  if(!actor.data?.active||!readingRoles.includes(actor.data.role))
   return fail(origin,403,"manager_not_authorized");
  const role=txt(actor.data.role);
  if(Deno.env.get("UP_INDEPENDENT_MANAGER_ENABLED")!=="true"){
   const gate=await db.from("up_settings").select("value").eq("id","runtime_manager").maybeSingle();
   if(gate.error)throw gate.error;
   if(gate.data?.value?.enabled!==true)return fail(origin,503,"independent_manager_disabled");
  }
  const raw=await req.text();
  if(new TextEncoder().encode(raw).length>maxPayload)return fail(origin,413,"payload_too_large");
  let body:any;try{body=JSON.parse(raw)}catch{return fail(origin,400,"invalid_json")}
  const action=txt(body?.action).toLowerCase();
  const own={id:uid,role,name:txt(actor.data.display_name)};
  if(action==="bootstrap")return reply(origin,{ok:true,user:own});
  // Sensitive readiness state is visible only AFTER verified Firebase manager JWT + server allowlist.
  if(action==="integration_health"){
   authorizeRole(role,privateRoles);
   const configured=(name:string,min=1)=>txt(Deno.env.get(name)).length>=min;
   const enabled=(name:string)=>Deno.env.get(name)==="true";
   const checks=[
    {id:"bridge",label:"Assinatura dos pedidos",ready:configured("UP_BRIDGE_SECRET",32)},
    {id:"tracking",label:"Assinatura de GPS",ready:configured("UP_TRACKING_SECRET",32)},
    {id:"status_endpoint",label:"Destino de retorno à loja",ready:txt(Deno.env.get("UP_STATUS_STORE_ENDPOINT"))==="https://fdqqwdplprzpqufpgdrm.supabase.co/functions/v1/up-status-receiver"},
    {id:"status_worker",label:"Autorização do retorno",ready:configured("UP_STATUS_WORKER_TOKEN",32)},
    {id:"manager_origin",label:"Domínio permitido do painel",ready:txt(Deno.env.get("UP_MANAGER_ALLOWED_ORIGINS")).split(",").some(s=>s.trim().startsWith("https://"))},
    {id:"firebase",label:"Firebase próprio do UP",ready:configured("UP_FIREBASE_PROJECT_ID",5)&&txt(Deno.env.get("UP_FIREBASE_PROJECT_ID"))!=="rodrigues-d6566"},
    {id:"customer_origin",label:"Domínio permitido do cliente",ready:txt(Deno.env.get("UP_CUSTOMER_ALLOWED_ORIGINS")).split(",").some(s=>s.trim()==="https://rodriguesacaiecia.web.app")},
    {id:"fcm",label:"Serviço de notificações",ready:configured("UP_FCM_SERVICE_ACCOUNT_JSON",50)&&configured("UP_PUSH_WORKER_TOKEN",32)}
   ];
   const flags=[
    {id:"manager",label:"UP Gestor",enabled:enabled("UP_INDEPENDENT_MANAGER_ENABLED")},
    {id:"driver",label:"Corridas no Android",enabled:enabled("UP_INDEPENDENT_DRIVER_ENABLED")},
    {id:"registration",label:"Cadastro independente",enabled:enabled("UP_INDEPENDENT_REGISTRATION_ENABLED")},
    {id:"relay",label:"Status para loja",enabled:enabled("UP_STATUS_ENABLED")},
    {id:"customer",label:"GPS para cliente",enabled:enabled("UP_CUSTOMER_TRACKING_ENABLED")},
    {id:"push",label:"Ofertas FCM",enabled:enabled("UP_PUSH_ENABLED")}
   ];
   return reply(origin,{ok:true,checks,flags,note:"Credenciais nunca são exibidas; configuração da loja deve ser validada separadamente."});
  }

  // Diagnóstico real e somente leitura UP -> loja, assinado com HMAC.
  // Não simula nem cria uma corrida, não muda nenhum pedido, não expõe chaves.
  if(action==="integration_probe"){
   authorizeRole(role,privateRoles);
   const expected="https://fdqqwdplprzpqufpgdrm.supabase.co/functions/v1/up-status-receiver";
   const destination=txt(Deno.env.get("UP_STATUS_STORE_ENDPOINT"));
   const secret=Deno.env.get("UP_BRIDGE_SECRET")||"";
   if(destination!==expected||secret.length<32)
    return reply(origin,{ok:true,probe:{
     connection_ok:false,callback_enabled:false,
     status:"missing_configuration",message:"Confira destino de retorno e chave compartilhada."}});
   const payload=JSON.stringify({
    version:1,action:"bridge_probe",nonce:crypto.randomUUID()
   });
   const timestamp=String(Math.floor(Date.now()/1000));
   const key=await crypto.subtle.importKey("raw",new TextEncoder().encode(secret),
    {name:"HMAC",hash:"SHA-256"},false,["sign"]);
   const signature=new Uint8Array(await crypto.subtle.sign("HMAC",key,
    new TextEncoder().encode(timestamp+"\n"+payload)));
   const hex=Array.from(signature,b=>b.toString(16).padStart(2,"0")).join("");
   let response:Response;
   try{
    response=await fetch(destination,{method:"POST",
     headers:{"content-type":"application/json","x-up-timestamp":timestamp,
      "x-up-signature":hex},
     body:payload,signal:AbortSignal.timeout(9000)});
   }catch{
    return reply(origin,{ok:true,probe:{
     connection_ok:false,callback_enabled:false,
     status:"network_error",message:"Não foi possível alcançar o banco da loja."}});
   }
   let result:any;try{result=await response.json()}catch{result={}}
   const connected=response.ok&&result?.ok===true&&result?.probe===true&&
    result?.signature_verified===true;
   return reply(origin,{ok:true,probe:{
    connection_ok:connected,
    callback_enabled:connected&&result?.callback_enabled===true,
    status:connected?"signed_connection_ok":response.status===401?
     "signature_mismatch":response.status===503?"store_not_ready":"store_rejected",
    message:connected?"Os dois bancos validaram a mesma chave de integração.":
     response.status===401?"As chaves dos dois projetos não coincidem.":
     "A loja não confirmou o teste seguro de comunicação."
   }});
  }

  if(action==="dashboard"){
   const [jobs,couriers,applications,payouts]=await Promise.all([
    db.from("up_jobs").select("id,status,assigned_courier_id,merchant_order_code,updated_at").order("updated_at",{ascending:false}).limit(1000),
    db.from("up_couriers").select("id,online,state").limit(500),
    db.from("up_courier_applications").select("id,state").limit(500),
    db.from("up_payouts").select("id,status,amount").limit(500)
   ]);
   for(const r of [jobs,couriers,applications,payouts])if(r.error)throw r.error;
   const all=jobs.data||[],staff=couriers.data||[],apps=applications.data||[],paid=payouts.data||[];
   const active=all.filter(x=>!["DELIVERED","CANCELLED","FAILED"].includes(x.status));
   return reply(origin,{ok:true,
    metrics:{active:active.length,awaiting:active.filter(x=>["WAITING_DRIVER","OFFERED"].includes(x.status)).length,
     online:staff.filter(x=>x.online&&x.state==="APPROVED").length,
     pending:apps.filter(x=>["PENDING","NEEDS_CORRECTION"].includes(x.state)).length,
     payout_pending:paid.filter(x=>x.status==="REQUESTED").length},
    sampled:all.length===1000,
     attention:active.filter(x=>x.status==="WAITING_DRIVER"||x.status==="OFFERED"||
       (x.updated_at&&Date.now()-Date.parse(x.updated_at)>20*60*1000))
       .slice(0,8).map(x=>({id:x.id,code:txt(x.merchant_order_code).slice(0,45),
         status:x.status,updated_at:x.updated_at||null,
         assigned:x.assigned_courier_id!=null}))});
  }
  // Authenticated UP dispatchers only; no keys or internal IDs from the browser are trusted.
  // Novas lojas começam como rascunho e exigem liberação administrativa posterior.
  if(action==="merchants_list"){
   authorizeRole(role,privateRoles);
   const merchants=await db.from("up_merchants")
    .select("id,slug,display_name,state,created_at,up_merchant_locations(id,label,street,number,neighborhood,city,state_code,state,is_default)")
    .order("display_name",{ascending:true}).limit(200);
   if(merchants.error)throw merchants.error;
   return reply(origin,{ok:true,merchants:(merchants.data||[]).map((m:any)=>({
    id:m.id,slug:m.slug,display_name:m.display_name,state:m.state,
    created_at:m.created_at,
    locations:(m.up_merchant_locations||[]).map((l:any)=>({
     id:l.id,label:l.label,street:l.street,number:l.number,
     neighborhood:l.neighborhood,city:l.city,state_code:l.state_code,
     state:l.state,is_default:l.is_default
    }))
   }))});
  }
  if(action==="merchant_draft_create"){
   if(role!=="OWNER")return fail(origin,403,"owner_required");
   const displayName=txt(body.display_name).slice(0,180);
   const slug=txt(body.slug).toLowerCase();
   const loc=obj(body.location);
   const label=txt(loc.label).slice(0,120);
   const street=txt(loc.street).slice(0,180);
   const number=txt(loc.number).slice(0,20);
   const neighborhood=txt(loc.neighborhood).slice(0,120);
   const city=txt(loc.city).slice(0,120);
   const stateCode=txt(loc.state_code).toUpperCase();
   if(displayName.length<3||displayName.length>150||
      !/^[a-z0-9][a-z0-9-]{2,69}$/.test(slug)||
      label.length<2||street.length<3||city.length<2||
      !/^[A-Z]{2}$/.test(stateCode))
    return fail(origin,422,"invalid_merchant_draft");
   const result=await db.rpc("up_manager_create_merchant_draft",{
    p_actor:uid,p_display_name:displayName,p_slug:slug,
    p_label:label,p_street:street,p_number:number,
    p_neighborhood:neighborhood,p_city:city,p_state_code:stateCode
   });
   if(result.error){
    if(result.error.code==="23505")return fail(origin,409,"merchant_slug_taken");
    console.error("[UP merchant draft]",txt(result.error.code).slice(0,25));
    return fail(origin,422,"merchant_registration_failed");
   }
   const created=result.data?.[0];
   if(!created?.merchant_id||!created?.location_id)
    return fail(origin,500,"merchant_draft_not_confirmed");
   return reply(origin,{ok:true,merchant_id:created.merchant_id,
    location_id:created.location_id,state:"DRAFT",
    note:"Loja registrada como rascunho; nenhuma corrida é liberada."});
  }

  if(action==="merchant_locations"){
   authorizeRole(role,operatingRoles);
   const r=await db.from("up_merchants")
    .select("id,display_name,state,up_merchant_locations(id,label,city,state,state_code,is_default,latitude,longitude,street,number,neighborhood)")
    .eq("state","ACTIVE").order("display_name",{ascending:true}).limit(100);
   if(r.error)throw r.error;
   return reply(origin,{ok:true,merchants:(r.data||[]).map((m:any)=>({
    id:m.id,display_name:m.display_name,
    locations:(m.up_merchant_locations||[]).filter((loc:any)=>loc.state==="ACTIVE")
     .map((loc:any)=>({id:loc.id,label:loc.label,city:loc.city,state_code:loc.state_code,is_default:loc.is_default,street:loc.street,number:loc.number,neighborhood:loc.neighborhood,latitude:loc.latitude,longitude:loc.longitude}))
   }))});
  }
  if(action==="create_manual_job"){
   authorizeRole(role,operatingRoles);
   const merchantId=id(body.merchant_id),locationId=id(body.location_id);
   const requestId=id(body.request_id),code=txt(body.order_code);
   const src=obj(body.dropoff);
   const destination: {
    street:string;number:string;neighborhood:string;city:string;state:string;
    complement:string;reference:string;location?:{lat:number;lng:number};
    location_source?:string;
   }={
    street:txt(src.street).slice(0,180),number:txt(src.number).slice(0,20),
    neighborhood:txt(src.neighborhood).slice(0,120),city:txt(src.city).slice(0,120),
    state:txt(src.state).slice(0,2),complement:txt(src.complement).slice(0,150),
    reference:txt(src.reference).slice(0,150)
   };
   // Preserve only user-confirmed map coordinates. An approximate street result
   // never becomes a precise delivery position without explicit confirmation.
   if(src.location!==undefined && src.location!==null){
    const point=obj(src.location),lat=point.lat,lng=point.lng;
    if(typeof lat!=="number"||typeof lng!=="number"||
      !Number.isFinite(lat)||!Number.isFinite(lng)||
      Math.abs(lat)>85||Math.abs(lng)>180||
      (lat===0&&lng===0)||Object.keys(point).some(k=>!["lat","lng"].includes(k)))
      return fail(origin,422,"invalid_delivery_coordinates");
    destination.location={lat:Math.round(lat*10000000)/10000000,
      lng:Math.round(lng*10000000)/10000000};
    destination.location_source="UP_MANAGER_PIN_CONFIRMED";
   }
   const name=txt(body.recipient_name).slice(0,150);
   const phone=txt(body.recipient_phone).replace(/\D/g,"").slice(0,15);
   if(!/^\d{3,32}$/.test(code)||name.length<2||phone.length<10||
      destination.street.length<3||destination.city.length<2)
    return fail(origin,422,"invalid_manual_request");
   const normalized={merchantId,locationId,requestId,code,destination,name,phone};
   const rawHash=await crypto.subtle.digest("SHA-256",
    new TextEncoder().encode(JSON.stringify(normalized)));
   const hash=Array.from(new Uint8Array(rawHash),x=>x.toString(16).padStart(2,"0")).join("");
   const r=await db.rpc("up_manager_manual_job",{
    p_merchant:merchantId,p_location:locationId,p_request_id:requestId,
    p_code:code,p_dropoff:destination,p_name:name,p_phone:phone,
    p_actor:uid,p_fingerprint:hash
   });
   if(r.error)throw r.error;
   return reply(origin,{ok:true,job:r.data?.[0]||null,
    billing_status:"NOT_QUOTED",note:"Nenhuma cobrança ou repasse foi gerado."});
  }
  if(action==="jobs_list"){
   const r=await db.from("up_jobs")
    .select("id,merchant_order_code,merchant_order_id,recipient_name,collection_amount,status,assigned_courier_id,received_at,updated_at,delivered_at,metadata")
    .order("updated_at",{ascending:false}).limit(250);
   if(r.error)throw r.error;
   return reply(origin,{ok:true,jobs:(r.data||[]).map(({metadata,...job}:any)=>({...job,courier_quote_amount:metadata?.courier_quote_amount??null,quote_mode:metadata?.quote_mode??null}))});
  }
  if(action==="job_detail"){
   const jobId=id(body.job_id);
   const [job,events,offers]=await Promise.all([
    db.from("up_jobs")
     .select("id,merchant_order_code,recipient_name,recipient_phone,pickup,dropoff,collection_amount,status,assigned_courier_id,received_at,updated_at,delivered_at,metadata")
     .eq("id",jobId).maybeSingle(),
    db.from("up_job_events").select("event_id,status,sequence,source,occurred_at,delivery_to_store_state")
     .eq("job_id",jobId).order("sequence",{ascending:true}).limit(100),
    db.from("up_dispatch_offers").select("id,courier_id,status,created_at,expires_at,responded_at")
     .eq("job_id",jobId).order("created_at",{ascending:false}).limit(30)
   ]);
   for(const r of [job,events,offers])if(r.error)throw r.error;
   if(!job.data)return fail(origin,404,"job_not_found");
   return reply(origin,{ok:true,job:job.data,events:events.data||[],offers:offers.data||[]});
  }
  // Diagnóstico sem geolocalização precisa e sem tokens privados.
  // Apenas gestor autorizado pode verificar readiness de um entregador.
  if(action==="driver_diagnostics"){
   authorizeRole(role,privateRoles);
   const courierId=id(body.courier_id);
   const [courier,devices,activeJob]=await Promise.all([
    db.from("up_couriers")
     .select("id,display_name,state,online,last_location_at,tracking_enabled,metadata,firebase_uid")
     .eq("id",courierId).maybeSingle(),
    db.from("up_driver_devices").select("id,active,updated_at")
     .eq("courier_id",courierId).eq("active",true).limit(20),
    db.from("up_jobs").select("id,status")
     .eq("assigned_courier_id",courierId)
     .not("status","in",'("DELIVERED","CANCELLED","FAILED")')
     .order("updated_at",{ascending:false}).limit(1)
   ]);
   if(courier.error||devices.error||activeJob.error)throw Error("diagnostics_query_failed");
   if(!courier.data)return fail(origin,404,"courier_not_found");
   const c=courier.data;
   const telemetry=obj(obj(c.metadata).telemetry);
   const seen=Date.parse(txt(telemetry.at));
   const gps=Date.parse(txt(c.last_location_at));
   const recent=(value:number,range:number)=>
    Number.isFinite(value)&&Date.now()-value>=-30000&&Date.now()-value<=range;
   const battery=Number(telemetry.battery_level);
   return reply(origin,{ok:true,driver:{
    id:c.id,name:c.display_name,state:c.state,online:c.online===true,
    firebase_linked:txt(c.firebase_uid).length>=8,
    push_registered:(devices.data||[]).length>0,
    push_device_count:(devices.data||[]).length,
    battery_percent:Number.isInteger(battery)&&battery>=0&&battery<=100?battery:null,
    battery_recent:recent(seen,300000),
    gps_recent:recent(gps,120000),
    gps_last_at:c.last_location_at||null,
    gps_tracking_enabled:c.tracking_enabled===true,
    active_job_status:activeJob.data?.[0]?.status||null,
    note:"Sem coordenadas, contatos, chaves privadas ou tokens do entregador."
   }});
  }

  // Dispatchers can see fresh live GPS only while the approved courier is online.
  // No offline tracking, contacts, customer data or route history is returned.
  if(action==="operations_map"){
   authorizeRole(role,operatingRoles);
   const r=await db.from("up_couriers")
     .select("id,display_name,online,state,tracking_enabled,last_lat,last_lng,last_location_at")
     .eq("online",true).eq("state","APPROVED").limit(200);
   if(r.error)throw r.error;
   const now=Date.now(),staff=r.data||[];
   const fresh=staff.filter((c:any)=>{
     const t=Date.parse(txt(c.last_location_at));
     const lat=Number(c.last_lat),lng=Number(c.last_lng);
     return c.tracking_enabled===true&&Number.isFinite(t)&&t<=now+30000&&
       now-t<=5*60*1000&&Number.isFinite(lat)&&Number.isFinite(lng)&&
       lat>=-85&&lat<=85&&lng>=-180&&lng<=180&&!(lat===0&&lng===0);
   });
   const busyById:Record<string,string>={};
   if(fresh.length){
     const jobs=await db.from("up_jobs").select("assigned_courier_id,status")
       .in("assigned_courier_id",fresh.map((c:any)=>c.id))
       .not("status","in",'("DELIVERED","CANCELLED","FAILED")').limit(250);
     if(jobs.error)throw jobs.error;
     for(const job of jobs.data||[])if(job.assigned_courier_id)
       busyById[job.assigned_courier_id]=job.status;
   }
   return reply(origin,{ok:true,refreshed_at:new Date(now).toISOString(),
     total_online:staff.length,stale_or_unavailable:staff.length-fresh.length,
     couriers:fresh.map((c:any)=>({
       id:c.id,name:txt(c.display_name).slice(0,90),
       lat:Number(c.last_lat),lng:Number(c.last_lng),
       last_location_at:c.last_location_at,mission_status:busyById[c.id]||null
     }))
   });
  }

  // Rejections and expiry events: never count them as completed or earned rides.
  if(action==="offer_history"){
   authorizeRole(role,operatingRoles);
   const offers=await db.from("up_dispatch_offers")
     .select("id,job_id,courier_id,status,created_at,responded_at,expires_at")
     .in("status",["DECLINED","EXPIRED"])
     .order("created_at",{ascending:false}).limit(120);
   if(offers.error)throw offers.error;
   const list=offers.data||[];
   if(!list.length)return reply(origin,{ok:true,offers:[]});
   const jobIds=[...new Set(list.map((o:any)=>o.job_id).filter(Boolean))];
   const courierIds=[...new Set(list.map((o:any)=>o.courier_id).filter(Boolean))];
   const [jobs,couriers]=await Promise.all([
     db.from("up_jobs").select("id,merchant_order_code").in("id",jobIds).limit(120),
     db.from("up_couriers").select("id,display_name").in("id",courierIds).limit(120)
   ]);
   if(jobs.error||couriers.error)throw Error("offer_history_query_failed");
   const codes=new Map((jobs.data||[]).map((x:any)=>[x.id,txt(x.merchant_order_code)]));
   const names=new Map((couriers.data||[]).map((x:any)=>[x.id,txt(x.display_name)]));
   return reply(origin,{ok:true,offers:list.map((o:any)=>({
     id:o.id,job_id:o.job_id,
     job_code:codes.get(o.job_id)||txt(o.job_id).slice(0,8),
     courier:names.get(o.courier_id)||"Entregador",
     status:o.status,created_at:o.created_at,
     responded_at:o.responded_at,expires_at:o.expires_at
   }))});
  }
  if(action==="couriers_list"){
   const r=await db.from("up_couriers")
    .select("id,display_name,phone,state,online,tracking_enabled,last_location_at,vehicle,updated_at")
    .order("display_name",{ascending:true}).limit(500);
   if(r.error)throw r.error;
   return reply(origin,{ok:true,couriers:r.data||[]});
  }
  if(action==="applications_list"){
   authorizeRole(role,privateRoles);
   const r=await db.from("up_courier_applications")
    .select("id,full_name,phone,email,state,vehicle,reviewed_at,reviewed_by,created_at")
    .order("created_at",{ascending:false}).limit(250);
   if(r.error)throw r.error;
   return reply(origin,{ok:true,applications:r.data||[]});
  }
  if(action==="enrollment_security_audit"){
   authorizeRole(role,["OWNER"]);
   const r=await db.from("up_enrollment_security_audit").select("id,created_at,actor,action,entity_id,details").eq("entity_id",id(body.application_id)).order("created_at",{ascending:false}).limit(100);
   if(r.error)throw r.error;return reply(origin,{ok:true,events:r.data||[]});
  }
  if(action==="application_detail"){
   authorizeRole(role,privateRoles);
   const r=await db.from("up_courier_applications")
    .select("id,full_name,phone,email,state,vehicle,documents,payment_details,reviewed_at,reviewed_by,created_at")
    .eq("id",id(body.application_id)).maybeSingle();
   if(r.error)throw r.error;
   if(!r.data)return fail(origin,404,"application_not_found");
   if(obj(r.data.documents).enrollment_files)return fail(origin,409,"use_enrollment_detail_v2");
   return reply(origin,{ok:true,application:r.data});
  }
  if(action==="renewals_for_courier"){
   authorizeRole(role,privateRoles);
   const c=await db.from("up_couriers").select("firebase_uid").eq("id",id(body.courier_id)).maybeSingle();
   if(c.error)throw c.error;if(!c.data)return fail(origin,404,"courier_not_found");
   const a=await db.from("up_courier_applications").select("id").eq("firebase_uid",c.data.firebase_uid).maybeSingle();
   if(a.error)throw a.error;if(!a.data)return reply(origin,{ok:true,renewals:[]});
   const r=await db.from("up_document_renewals").select("id,kind,state,files,reason,created_at,verified_until").eq("application_id",a.data.id).order("created_at",{ascending:false}).limit(30);
   if(r.error)throw r.error;
   const result=[];
   for(const item of r.data||[]){
    const links:Record<string,string>={};
    if(item.state==="PENDING")for(const [k,v] of Object.entries(obj(item.files))){
     const path=txt(obj(v).path);
     if(!/^[0-9a-f]{64}\/[0-9a-f-]{36}\/(cnh_front|cnh_back|crlv)\.jpg$/.test(path)||!path.endsWith("/"+k+".jpg"))return fail(origin,422,"invalid_attachments");
     const signed=await db.storage.from("up-enrollment-private").createSignedUrl(path,180);if(signed.error)throw signed.error;links[k]=signed.data.signedUrl;
    }
    result.push({id:item.id,kind:item.kind,state:item.state,reason:item.reason,created_at:item.created_at,verified_until:item.verified_until,links});
   }
   if(result.some(x=>Object.keys(x.links).length)){
    const audit=await db.from("up_enrollment_security_audit").insert({actor:uid,action:"RENEWAL_LINKS_ISSUED",entity_id:a.data.id,details:{count:result.filter(x=>Object.keys(x.links).length).length}});if(audit.error)throw audit.error;
   }
   return reply(origin,{ok:true,renewals:result});
  }
  if(action==="review_renewal"){
   authorizeRole(role,privateRoles);
   const due=txt(body.verified_until);
   if(due&&!/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(due))return fail(origin,422,"invalid_review_date");
   const r=await db.rpc("up_manager_review_renewal",{p_renewal:id(body.renewal_id),p_manager:uid,p_decision:txt(body.decision).toUpperCase(),p_reason:txt(body.reason).slice(0,500),p_verified_until:due||null});
   if(r.error){const code=txt(r.error.message);if(["review_stale","invalid_review","invalid_review_date","invalid_attachments","renewal_not_available"].includes(code))return fail(origin,422,code);throw r.error}
   return reply(origin,{ok:true});
  }
  if(action==="document_compliance"){
   authorizeRole(role,privateRoles);
   const r=await db.rpc("up_courier_document_status",{p_courier:id(body.courier_id)});
   if(r.error)throw r.error;
   return reply(origin,{ok:true,compliance:r.data});
  }
  if(action==="enrollment_detail_v2"){
   authorizeRole(role,privateRoles);
   const r=await db.from("up_courier_applications").select("id,full_name,phone,email,state,vehicle,documents,payment_details,reviewed_at,reviewed_by,created_at").eq("id",id(body.application_id)).maybeSingle();
   if(r.error)throw r.error;
   if(!r.data)return fail(origin,404,"application_not_found");
   const a=r.data,docs=obj(a.documents),files=obj(docs.enrollment_files);
   if(!Object.keys(files).length)return reply(origin,{ok:true,legacy:true});
   const safeFiles:Record<string,any>={};
   for(const k of ["cnh_front","cnh_back","crlv","selfie","identity_front","identity_back"]){
    const f=obj(files[k]),path=txt(f.path);
    if(!path)continue;
    if(!/^[0-9a-f]{64}\/[0-9a-f-]{36}\/(cnh_front|cnh_back|crlv|selfie|identity_front|identity_back)\.jpg$/.test(path)||!path.endsWith("/"+k+".jpg"))return fail(origin,422,"invalid_attachments");
    const signed=await db.storage.from("up-enrollment-private").createSignedUrl(path,180);
    if(signed.error)throw signed.error;
    safeFiles[k]={status:f.status,reason:f.reason,reviewed_at:f.reviewed_at,url:signed.data.signedUrl};
   }
   const audit=await db.from("up_enrollment_security_audit").insert({actor:uid,action:"DOCUMENT_LINKS_ISSUED",entity_id:a.id,details:{count:Object.keys(safeFiles).length}});if(audit.error)throw audit.error;
   return reply(origin,{ok:true,application:{id:a.id,full_name:a.full_name,phone:a.phone,email:a.email,state:a.state,vehicle:a.vehicle,documents:{cpf:docs.cpf,birth_date:docs.birth_date,address:docs.address,email_verified:docs.email_verified,cpf_checksum_valid:docs.cpf_checksum_valid,phone_verified:docs.phone_verified,review_checks:docs.review_checks,review_note:docs.review_note},payment_details:a.payment_details,reviewed_at:a.reviewed_at},files:safeFiles,batch:txt(obj(files.selfie).path).split("/")[1]});
  }
  if(action==="enrollment_review_v2"){
   authorizeRole(role,privateRoles);
   const decision=txt(body.decision).toUpperCase();
   if(!["SAVE","APPROVED","NEEDS_CORRECTION","REJECTED"].includes(decision))return fail(origin,422,"invalid_review");
   const dateValue=(v:unknown)=>{const d=txt(v);if(!d)return null;if(!/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(d))throw Error("invalid_review_date");return d};
   const r=await db.rpc("up_manager_review_enrollment_v2",{p_application:id(body.application_id),p_manager:uid,p_decision:decision,p_reviews:obj(body.reviews),p_reason:txt(body.reason).slice(0,500),p_cnh_expiry:dateValue(body.cnh_expiry),p_crlv_valid_until:dateValue(body.crlv_valid_until),p_expected_batch:txt(body.batch)});
   if(r.error){const code=txt(r.error.message);if(["invalid_review","review_stale","enrollment_review_incomplete","invalid_license_expiry","invalid_crlv_deadline","reason_required","invalid_attachments","application_review_required"].includes(code))return fail(origin,422,code);throw r.error}
   return reply(origin,{ok:true,result:r.data});
  }
  if(action==="review_application"){
   authorizeRole(role,privateRoles);
   const decision=txt(body.decision).toUpperCase(),reason=txt(body.reason).slice(0,500);
   if(!["APPROVED","NEEDS_CORRECTION","REJECTED"].includes(decision))
    return fail(origin,422,"invalid_review");
   if(decision!=="APPROVED"&&reason.length<5)return fail(origin,422,"reason_required");
   const target=await db.from("up_courier_applications").select("documents").eq("id",id(body.application_id)).maybeSingle();
   if(target.error)throw target.error;
   if(obj(target.data?.documents).enrollment_files)return fail(origin,409,"use_enrollment_review_v2");
   const r=await db.rpc("up_manager_review_application",{
    p_application:id(body.application_id),p_decision:decision,p_manager:uid,p_reason:reason
   });
   if(r.error)throw r.error;
   return reply(origin,{ok:true,result:r.data?.[0]||null});
  }
  if(action==="set_driver_state"){
   authorizeRole(role,privateRoles);
   const state=txt(body.state).toUpperCase();
   if(!["APPROVED","SUSPENDED"].includes(state))return fail(origin,422,"invalid_driver_state");
   const r=await db.rpc("up_manager_set_driver_state",{
    p_courier:id(body.courier_id),p_state:state,p_manager:uid
   });
   if(r.error)throw r.error;
   return reply(origin,{ok:true,updated:r.data===true});
  }

  // Leitura autenticada. Não executa cobrança nem gera pedidos.
  if(action==="arrival_policy_get"){
   authorizeRole(role,operatingRoles);
   const p=await db.from("up_settings").select("value").eq("id","arrival_policy").maybeSingle();
   if(p.error)throw p.error;
   return reply(origin,{ok:true,arrival:p.data?.value||{"enabled":false,"dynamic":true,"minutes":15,"min_minutes":5,"max_minutes":30,"buffer_minutes":4,"speed_kmh":20,"dispatch_radius_km":10}});
  }
  if(action==="arrival_policy_save"){
   authorizeRole(role,privateRoles);
   const value=body.value;
   if(!value||typeof value!=="object"||Array.isArray(value)||typeof value.enabled!=="boolean"||typeof value.dynamic!=="boolean")return fail(origin,422,"invalid_arrival_policy");
   const normalized={enabled:value.enabled,dynamic:value.dynamic,minutes:value.minutes,min_minutes:value.min_minutes,max_minutes:value.max_minutes,buffer_minutes:value.buffer_minutes,speed_kmh:value.speed_kmh,dispatch_radius_km:value.dispatch_radius_km};
   const ranges=[[normalized.minutes,5,60],[normalized.min_minutes,3,60],[normalized.max_minutes,3,90],[normalized.buffer_minutes,0,30],[normalized.speed_kmh,5,60],[normalized.dispatch_radius_km,1,30]];
   if(ranges.some(([v,min,max])=>!Number.isInteger(v)||v<min||v>max)||normalized.min_minutes>normalized.max_minutes)return fail(origin,422,"invalid_arrival_policy");
   const saved=await db.rpc("up_arrival_policy_save",{p_actor:uid,p_value:normalized});
   if(saved.error)throw saved.error;
   return reply(origin,{ok:true,arrival:saved.data});
  }
  if(action==="pricing_policy_get"){
   authorizeRole(role,operatingRoles);
   const [tariff,policy]=await Promise.all([
    db.from("up_tariff_settings").select("minimum_amount,per_km,enabled,updated_at,grouping_enabled,wait_block_minutes,wait_block_amount").eq("id",1).maybeSingle(),
    db.from("up_settings").select("value,updated_at").eq("id","waiting_policy").maybeSingle()
   ]);
   if(tariff.error||policy.error)throw Error("pricing_policy_unavailable");
   return reply(origin,{ok:true,tariff:tariff.data||null,
    waiting:policy.data?.value||{block_minutes:5,block_amount:1,enabled:false},
    waiting_live:policy.data?.value?.enabled===true&&policy.data?.value?.simulation_only===false,
    grouping_live:tariff.data?.grouping_enabled===true});
  }
  // Parametrização de espera para simulação, isolada do financeiro até implementação transacional.
  if(action==="waiting_policy_save"){
   authorizeRole(role,privateRoles);
   const minutes=body.block_minutes,amount=body.block_amount;
   const activate=body.enabled===true;
   if(body.enabled!=null&&typeof body.enabled!=="boolean")return fail(origin,422,"invalid_waiting_policy");
   if(!Number.isInteger(minutes)||minutes<1||minutes>60||
    typeof amount!=="number"||!Number.isFinite(amount)||amount<0||amount>100||
    Math.abs(Math.round(amount*100)-amount*100)>0.000001)
    return fail(origin,422,"invalid_waiting_policy");
   const value={block_minutes:minutes,block_amount:amount,enabled:activate,simulation_only:!activate,
    updated_by:uid};
   const saved=await db.from("up_settings").upsert({id:"waiting_policy",value,updated_at:new Date().toISOString()},{onConflict:"id"});
   if(saved.error)throw saved.error;
   const audit=await db.from("up_audit_log").insert({actor:uid,action:"waiting_policy_configured",
    entity_type:"settings",entity_id:"waiting_policy",metadata:value});
   if(audit.error)throw audit.error;
   return reply(origin,{ok:true,waiting:value,waiting_live:activate});
  }
  if(action==="grouping_save"){
   authorizeRole(role,privateRoles);
   if(typeof body.enabled!=="boolean")return fail(origin,422,"invalid_grouping_policy");
   const updated=await db.from("up_tariff_settings")
    .update({grouping_enabled:body.enabled,updated_at:new Date().toISOString()})
    .eq("id",1).select("grouping_enabled").maybeSingle();
   if(updated.error)throw updated.error;
   if(!updated.data)return fail(origin,409,"tariff_not_configured");
   const audit=await db.from("up_audit_log").insert({
    actor:uid,action:"grouping_policy_changed",entity_type:"tariff",entity_id:"1",
    metadata:{grouping_enabled:body.enabled}
   });
   if(audit.error)throw audit.error;
   return reply(origin,{ok:true,grouping_enabled:body.enabled});
  }
  // Roteamento sob demanda, sem GPS de terceiros e sem repetir consultas automaticamente.
  // O servidor OSRM público é usado somente para simular; para tarifação em produção,
  // configurar infraestrutura de rotas com capacidade e SLA próprios.
  if(action==="route_preview"){
   authorizeRole(role,operatingRoles);
   const pts=body.points;
   if(!Array.isArray(pts)||pts.length<2||pts.length>4||
      pts.some((p:any)=>!p||typeof p.lat!=="number"||typeof p.lng!=="number"||
      !Number.isFinite(p.lat)||!Number.isFinite(p.lng)||
      Math.abs(p.lat)>85||Math.abs(p.lng)>180))
      return fail(origin,422,"invalid_route_points");
   const coords=pts.map((p:any)=>p.lng.toFixed(6)+","+p.lat.toFixed(6)).join(";");
   const url="https://router.project-osrm.org/route/v1/driving/"+coords+
      "?overview=full&geometries=geojson&steps=false";
   const ctrl=new AbortController(),timer=setTimeout(()=>ctrl.abort(),7500);
   try{
    const response=await fetch(url,{signal:ctrl.signal,headers:{"accept":"application/json"}});
    if(!response.ok)return fail(origin,503,"route_provider_unavailable");
    const data=await response.json();
    const route=data?.routes?.[0],meters=Number(route?.distance),secs=Number(route?.duration);
    if(!route||!Number.isFinite(meters)||meters<=0||!Number.isFinite(secs)||secs<=0)
     return fail(origin,422,"route_not_found");
    const line=Array.isArray(route.geometry?.coordinates)?route.geometry.coordinates:[];
    const step=Math.max(1,Math.ceil(line.length/550));
    const simplified=line.filter((_:unknown,i:number)=>i%step===0);
    if(line.length&&simplified[simplified.length-1]!==line[line.length-1])
     simplified.push(line[line.length-1]);
    return reply(origin,{ok:true,distance_km:Math.round(meters/10)/100,
      duration_minutes:Math.round(secs/6)/10,route_coordinates:simplified,
      source:"OSRM_DEMO",estimated:true,chargeable:false});
   }catch{return fail(origin,503,"route_provider_unavailable")}
   finally{clearTimeout(timer)}
  }
  if(action==="tariff_get"){
   authorizeRole(role,operatingRoles);
   const r=await db.from("up_tariff_settings").select("minimum_amount,per_km,enabled,updated_at").eq("id",1).maybeSingle();
   if(r.error)throw r.error;
   return reply(origin,{ok:true,tariff:r.data});
  }
  if(action==="tariff_save"){
   authorizeRole(role,privateRoles);
   const minimum=body.minimum_amount,perKm=body.per_km;
   if(typeof minimum!=="number"||typeof perKm!=="number"||typeof body.enabled!=="boolean"||!Number.isFinite(minimum)||!Number.isFinite(perKm)||minimum<0||minimum>500||perKm<0||perKm>100||Math.abs(Math.round(minimum*100)-minimum*100)>0.000001||Math.abs(Math.round(perKm*100)-perKm*100)>0.000001)
    return fail(origin,422,"invalid_tariff");
   const r=await db.rpc("up_tariff_save",{p_minimum:minimum,p_per_km:perKm,p_enabled:body.enabled,p_actor:uid});
   if(r.error)throw r.error;
   return reply(origin,{ok:true,tariff:r.data});
  }
  if(action==="send_offer"){
   authorizeRole(role,operatingRoles);
   const mins=Number(body.minutes??3);
   if(!Number.isInteger(mins)||mins<1||mins>10)return fail(origin,422,"invalid_expiration");
   const mode=body.quote_mode;
   // Preserve older clients while the new panel requires a quote.
   if(mode==null){
    const quoted=await db.from("up_job_quotes").select("job_id").eq("job_id",id(body.job_id)).maybeSingle();
    if(quoted.error)throw quoted.error;
    if(quoted.data)return fail(origin,422,"quote_required");
    const legacy=await db.rpc("up_manager_create_offer",{p_job:id(body.job_id),p_courier:id(body.courier_id),p_manager:uid,p_minutes:mins});
    if(legacy.error)throw legacy.error;
    return reply(origin,{ok:true,offer:legacy.data?.[0]||null});
   }
   if(mode!=="manual"&&mode!=="automatic")return fail(origin,422,"quote_required");
   const numeric=(v:unknown)=>typeof v==="number"&&Number.isFinite(v)?v:null;
   const amount=numeric(body.quote_amount),distance=numeric(body.route_distance_km),duration=numeric(body.route_duration_minutes);
   if((body.quote_amount!=null&&amount===null)||(body.route_distance_km!=null&&distance===null)||(body.route_duration_minutes!=null&&duration===null))
    return fail(origin,422,"invalid_quote");
   const r=await db.rpc("up_manager_create_quoted_offer",{
    p_job:id(body.job_id),p_courier:id(body.courier_id),p_manager:uid,p_minutes:mins,
    p_mode:mode,p_amount:amount,p_distance:distance,p_duration:duration
   });
   if(r.error)throw r.error;
   return reply(origin,{ok:true,offer:r.data?.[0]||null});
  }
  if(action==="finance"){
   authorizeRole(role,privateRoles);
   const [couriers,ledger,payouts]=await Promise.all([
    db.from("up_couriers").select("id,display_name").limit(500),
    db.from("up_wallet_transactions").select("courier_id,amount").limit(3000),
    db.from("up_payouts").select("id,courier_id,amount,status,requested_at,paid_at,payment_reference")
     .order("requested_at",{ascending:false}).limit(200)
   ]);
   for(const r of [couriers,ledger,payouts])if(r.error)throw r.error;
   const balances=(couriers.data||[]).map(c=>{
    const total=(ledger.data||[]).filter(x=>x.courier_id===c.id)
      .reduce((s,x)=>s+Number(x.amount||0),0);
    const reserved=(payouts.data||[]).filter(x=>x.courier_id===c.id&&
      ["REQUESTED","APPROVED","PAID"].includes(x.status))
      .reduce((s,x)=>s+Number(x.amount||0),0);
    return {courier_id:c.id,name:c.display_name,earned:total,available:total-reserved};
   });
   return reply(origin,{ok:true,balances,payouts:payouts.data||[],sampled:
    (ledger.data||[]).length===3000||(payouts.data||[]).length===200});
  }
  if(action==="payout_request"){
   authorizeRole(role,privateRoles);
   const amount=money(body.amount);
   if(!Number.isFinite(amount)||amount<=0||Math.abs(Math.round(amount*100)-amount*100)>0.000001)
    return fail(origin,422,"invalid_amount");
   const r=await db.rpc("up_manager_request_payout",{
    p_courier:id(body.courier_id),p_amount:amount,p_manager:uid
   });
   if(r.error)throw r.error;
   return reply(origin,{ok:true,payout_id:r.data});
  }
  if(action==="payout_confirm"){
   authorizeRole(role,privateRoles);
   const reference=txt(body.reference).slice(0,180);
   if(reference.length<5)return fail(origin,422,"reference_required");
   const r=await db.rpc("up_manager_confirm_payout",{
    p_payout:id(body.payout_id),p_manager:uid,p_reference:reference
   });
   if(r.error)throw r.error;
   return reply(origin,{ok:true,recorded:r.data===true});
  }
  if(action==="wallet"){
   authorizeRole(role,privateRoles);
   const r=await db.from("up_wallet_transactions").select("id,kind,amount,description,created_at,job_id")
    .eq("courier_id",id(body.courier_id)).order("created_at",{ascending:false}).limit(150);
   if(r.error)throw r.error;
   return reply(origin,{ok:true,transactions:r.data||[]});
  }
  if(action==="occurrences"){
   const r=await db.from("up_audit_log")
    .select("id,actor,action,entity_type,entity_id,metadata,created_at")
    .eq("action","driver_occurrence").order("created_at",{ascending:false}).limit(150);
   if(r.error)throw r.error;
   return reply(origin,{ok:true,occurrences:r.data||[]});
  }
  if(action==="audit"){
   authorizeRole(role,["OWNER"]);
   const r=await db.from("up_audit_log")
    .select("id,actor,action,entity_type,entity_id,metadata,created_at")
    .order("created_at",{ascending:false}).limit(150);
   if(r.error)throw r.error;
   return reply(origin,{ok:true,entries:r.data||[]});
  }
  return fail(origin,400,"unknown_action");
 }catch(error){
  const message=txt((error as any)?.message);
  const safe=[
   "invalid_uuid","insufficient_permissions","application_not_found",
   "invalid_review","incomplete_application","approved_courier_missing",
   "suspend_existing_driver_separately","courier_not_found","driver_has_active_job",
   "job_unavailable","job_already_offered","courier_not_available","courier_busy",
   "invalid_manual_request","invalid_delivery_address","manual_request_conflict",
   "merchant_not_active","pickup_not_active",
   "pix_review_required","insufficient_wallet_balance","invalid_payout","payout_not_found","invalid_tariff","invalid_quote","quote_required","tariff_not_configured","quote_already_active",
   "payout_already_paid_different_reference","payout_cannot_be_paid"
  ];
  if(safe.includes(message))return fail(origin,message==="insufficient_permissions"?403:409,message);
  console.error("[UP manager independent] operation_failed");
  return fail(origin,500,"manager_operation_failed");
 }
});
