import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2.56.1";
import { createRemoteJWKSet, jwtVerify } from "npm:jose@5.9.6";

const project = "rodrigues-d6566";
const jwks = createRemoteJWKSet(new URL("https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com"));
const reply = (body: unknown, status=200) => new Response(JSON.stringify(body), {status, headers: {"Content-Type":"application/json","Cache-Control":"no-store"}});
Deno.serve(async (req: Request) => {
  if (req.method !== "POST") return reply({error:"method_not_allowed"},405);
  const token = (req.headers.get("authorization") || "").replace(/^Bearer\s+/i,"");
  let uid: string;
  try {
    const verified = await jwtVerify(token,jwks,{algorithms:["RS256"],issuer:"https://securetoken.google.com/"+project,audience:project,clockTolerance:5});
    uid = String(verified.payload.sub || "");
    if (!uid || uid.length>128 || uid.includes("/")) throw new Error("identity");
  } catch { return reply({error:"UP-AUT-001"},401); }
  try {
    const profile = await fetch("https://firestore.googleapis.com/v1/projects/"+project+"/databases/(default)/documents/entregadores/"+encodeURIComponent(uid),{headers:{Authorization:"Bearer "+token},signal:AbortSignal.timeout(7000)});
    if (!profile.ok) return reply({error:"UP-AUT-002"},403);
    const fields = (await profile.json()).fields || {};
    const approval = String(fields.statusAprovacao?.stringValue || fields.approvalStatus?.stringValue || "").toLowerCase();
    if (fields.ativo?.booleanValue === false || fields.aprovado?.booleanValue === false || (approval && !["aprovado","approved"].includes(approval))) return reply({error:"UP-AUT-002"},403);
    const raw = await req.text();
    if (raw.length > 4096) return reply({error:"invalid_report"},413);
    const body = JSON.parse(raw);
    if (!body || typeof body !== "object" || Array.isArray(body)) return reply({error:"invalid_report"},400);
    const flag = (k:string) => body[k] === true;
    const report = {
      schema:1, app_version:String(body.app_version || "").replace(/[^a-zA-Z0-9._-]/g,"").slice(0,48),
      android_sdk:Math.max(0,Math.min(100,Math.floor(Number(body.android_sdk)||0))),
      internet:flag("internet"), online:flag("online"), location_permission:flag("location_permission"),
      gps_enabled:flag("gps_enabled"), notifications_enabled:flag("notifications_enabled"),
      battery_unrestricted:flag("battery_unrestricted"), battery_level:Math.max(-1,Math.min(100,Math.floor(Number(body.battery_level ?? -1)||0))),
      charging:flag("charging"), server_reachable:true, profile_verified:true
    };
    const admin = createClient(Deno.env.get("SUPABASE_URL")!,Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,{auth:{persistSession:false,autoRefreshToken:false}});
    const now=Date.now(), bucket=Math.floor(now/300000);
    const bytes=crypto.getRandomValues(new Uint8Array(8));
    const code="UP-"+Array.from(bytes,b=>b.toString(16).padStart(2,"0")).join("").toUpperCase();
    const expiry=new Date(now+72*3600000).toISOString();
    const result=await admin.from("up_driver_support_reports").insert({code,driver_uid:uid,rate_bucket:bucket,report,expires_at:expiry}).select("code,expires_at").single();
    if (result.error?.code === "23505") {
      const prior=await admin.from("up_driver_support_reports").select("code,expires_at").eq("driver_uid",uid).eq("rate_bucket",bucket).gt("expires_at",new Date(now).toISOString()).maybeSingle();
      if (prior.data) return reply(prior.data);
    }
    if (result.error || !result.data) return reply({error:"UP-SUP-001"},503);
    return reply(result.data);
  } catch { return reply({error:"UP-SUP-001"},503); }
});
