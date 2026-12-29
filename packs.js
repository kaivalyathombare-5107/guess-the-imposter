const categories = [
  ['software', 'Software & IT', '⌘', 'branch/fork,cache/cookie,class/object,server/router,bug/incident,queue/stack,variable/constant,compiler/interpreter,database/spreadsheet,library/framework,patch/update,firewall/proxy,commit/push,terminal/editor,thread/process,backup/snapshot'],
  ['design', 'Design', '✦', 'wireframe/mockup,serif/sans serif,logo/icon,gradient/texture,margin/padding,grid/guides,contrast/saturation,tint/shade,prototype/storyboard,outline/fill,palette/swatch,collage/mood board,leading/kerning,alignment/balance,illustration/photograph,vector/raster'],
  ['marketing', 'Marketing', '↗', 'campaign/promotion,brand/product,click/impression,lead/prospect,newsletter/blog,tagline/slogan,segment/persona,reach/engagement,affiliate/sponsor,funnel/journey,survey/focus group,launch/teaser,retention/loyalty,brief/pitch,headline/caption,conversion/registration'],
  ['finance', 'Finance', '◈', 'invoice/receipt,revenue/profit,stocks/bonds,asset/liability,loan/lease,interest/dividend,budget/forecast,debit/credit,equity/capital,audit/review,expense/cost,merger/acquisition,broker/adviser,margin/markup,deposit/withdrawal,pension/savings'],
  ['people', 'People & HR', '◎', 'onboarding/orientation,hire/promotion,recruiter/interviewer,benefits/perks,salary/bonus,resume/cover letter,mentor/coach,intern/apprentice,training/workshop,policy/handbook,feedback/review,reference/referral,vacation/sabbatical,shift/schedule,retention/engagement,team/department'],
  ['operations', 'Operations', '⊞', 'inventory/catalog,warehouse/depot,vendor/supplier,shipment/delivery,dispatch/pickup,route/schedule,batch/lot,pallet/crate,barcode/label,checklist/procedure,inspection/audit,stockroom/showroom,lead time/cycle time,capacity/throughput,return/exchange,order/request'],
  ['food', 'Food & Cooking', '♨', 'waffle/pancake,lime/lemon,basil/mint,salsa/guacamole,cupcake/muffin,pesto/chimichurri,soup/stew,burger/sandwich,whisk/spatula,roast/broil,noodles/pasta,gelato/sorbet,pickle/olive,cinnamon/nutmeg,paprika/chili powder,quesadilla/burrito'],
  ['movies', 'Movies & TV', '▷', 'actor/stunt double,comedy/satire,trailer/teaser,sequel/spinoff,director/producer,credits/subtitles,documentary/biopic,script/storyboard,prop/costume,episode/pilot,cinema/theater,streaming/broadcast,soundtrack/score,remake/reboot,close-up/zoom,scene/sequence'],
];

export const packs = new Map(categories.map(([id, name, icon, words]) =>
  [id, { id, name, icon, pairs: words.split(',').map(pair => pair.split('/')) }]));
