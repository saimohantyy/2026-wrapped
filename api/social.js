// Socials hub lookup: YouTube / Threads / X / Last.fm by username.
// Free tiers only: week edge cache, negative cache, rate limit,
// per-run Apify charge cap. Apify Free = no card, no overage, hard stop.
const hits = new Map();
function rateLimited(ip){const now=Date.now();const a=(hits.get(ip)||[]).filter(t=>now-t<60000);a.push(now);hits.set(ip,a);if(hits.size>5000)hits.clear();return a.length>20;}
const UA={'User-Agent':'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131 Safari/537.36','Accept-Language':'en-US,en;q=0.9'};
function num(v){if(typeof v==='number')return v;if(typeof v!=='string')return null;const m=v.replace(/,/g,'').match(/([\d.]+)\s*([KMB])?/i);if(!m)return null;let n=parseFloat(m[1]);const s=(m[2]||'').toUpperCase();if(s==='K')n*=1e3;if(s==='M')n*=1e6;if(s==='B')n*=1e9;return Math.round(n);}
function str(v,max){return typeof v==='string'&&v.trim()?v.trim().slice(0,max||300):null;}
function https(v){const s=str(v,4096);return s&&/^https:\/\//.test(s)?s:null;}
async function apify(actor,input,token){
  const r=await fetch(`https://api.apify.com/v2/acts/${actor}/run-sync-get-dataset-items?token=${token}&timeout=50&maxTotalChargeUsd=0.03`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(input)});
  if(!r.ok)throw new Error('upstream '+r.status);
  const items=await r.json();return Array.isArray(items)?items:[];
}
function pickSocial(it,u){
  if(!it||typeof it!=='object')return null;
  const posts=Array.isArray(it.posts)?it.posts:(Array.isArray(it.tweets)?it.tweets:[]);
  return {username:str(it.username||it.handle||it.screenName||u,40),name:str(it.name||it.fullName||it.displayName,80),
    avatar:https(it.avatar||it.profilePicUrl||it.profilePicture||it.profile_image_url_https||it.image),
    followers:num(it.followersCount??it.followers??it.followerCount),following:num(it.followingCount??it.following??it.friendsCount),
    posts:num(it.postsCount??it.mediaCount??it.tweetsCount??it.statusesCount),bio:str(it.biography||it.bio||it.description,300),
    topPosts:posts.slice(0,6).map(p=>({text:str(p.text||p.caption||p.fullText,280),likes:num(p.likesCount??p.likes??p.favoriteCount),image:https(p.image||p.displayUrl||p.thumbnail),url:https(p.url)})).filter(p=>p.text||p.image)};
}
async function youtube(u){
  const handle=u.startsWith('@')?u:'@'+u;
  const r=await fetch(`https://www.youtube.com/${encodeURIComponent(handle)}`,{headers:UA});
  if(!r.ok)throw new Error('yt '+r.status);
  const html=await r.text();
  const grab=(re)=>{const m=html.match(re);return m?m[1]:null;};
  const name=grab(/"channelMetadataRenderer":\{"title":"([^"]+)"/)||grab(/<meta property="og:title" content="([^"]+)"/);
  const avatar=grab(/"avatar":\{"thumbnails":\[\{"url":"([^"]+)"/);
  const subs=grab(/"subscriberCountText":\{"simpleText":"([^"]+)"/)||grab(/([\d.,]+[KMB]?)\s+subscribers/i);
  const vids=grab(/"videosCountText":\{"runs":\[\{"text":"([\d,]+)"/)||grab(/([\d,]+)\s+videos/i);
  const views=grab(/"viewCountText":\{"simpleText":"([\d,]+) views"/);
  const bio=grab(/<meta property="og:description" content="([^"]*)"/);
  if(!name&&!subs)return null;
  return {username:handle.replace('@',''),name:str(name,80),avatar:https(avatar?avatar.replace(/\\u0026/g,'&'):null),
    subscribers:num(subs),videos:num(vids),views:num(views),bio:str(bio,300),topVideos:[]};
}
async function lastfm(u){
  const r=await fetch(`https://www.last.fm/user/${encodeURIComponent(u)}`,{headers:UA});
  if(!r.ok)throw new Error('lfm '+r.status);
  const html=await r.text();
  const play=html.match(/([\d,]+)\s*<\/[^>]+>\s*Scrobbles/i)||html.match(/Scrobbles[^<]*<[^>]+>([\d,]+)/i);
  const artists=[...html.matchAll(/\/music\/([^"/]+)"[^>]*>([^<]{2,60})<\/a>/g)].map(m=>m[2].trim());
  const uniq=[...new Set(artists)].slice(0,8).map(name=>({name,playcount:null,image:null}));
  if(!play&&!uniq.length)return null;
  return {username:u,name:u,avatar:null,playcount:play?num(play[1]):null,topArtists:uniq,topTracks:[]};
}
export default async function handler(req,res){
  res.setHeader('Access-Control-Allow-Origin','*');
  res.setHeader('Access-Control-Allow-Methods','GET, OPTIONS');
  if(req.method==='OPTIONS')return res.status(204).end();
  const ip=String(req.headers['x-forwarded-for']||'unknown').split(',')[0].trim();
  if(rateLimited(ip))return res.status(429).json({ok:false,error:'slow_down'});
  const platform=String(req.query.platform||'').toLowerCase();
  const u=String(req.query.u||'').trim().replace(/^@/,'');
  if(!/^[A-Za-z0-9._-]{1,40}$/.test(u))return res.status(400).json({ok:false,error:'invalid_username'});
  try{
    let data=null;
    if(platform==='youtube')data=await youtube(u);
    else if(platform==='lastfm')data=await lastfm(u);
    else if(platform==='threads'||platform==='x'){
      const token=process.env.APIFY_TOKEN;
      if(!token)return res.status(503).json({ok:false,error:'not_configured'});
      const items=platform==='threads'
        ?await apify('apify~threads-profile-api-scraper',{usernames:[u]},token)
        :await apify('apidojo~twitter-user-scraper',{usernames:[u]},token);
      data=pickSocial(items[0],u);
      if(data&&(data.followers==null&&!data.name))data=null;
    }else return res.status(400).json({ok:false,error:'bad_platform'});
    if(!data){res.setHeader('Cache-Control','public, s-maxage=3600, stale-while-revalidate=86400');return res.status(404).json({ok:false,error:'not_found'});}
    res.setHeader('Cache-Control','public, s-maxage=604800, stale-while-revalidate=2592000');
    return res.status(200).json({ok:true,data});
  }catch(e){return res.status(502).json({ok:false,error:'upstream'});}
}
