const everyday = [
  ['everyday', 'Everyday Things', '◉', 'bucket/mug,broom/mop,soap/shampoo,towel/napkin,pillow/cushion,bed/sofa,tap/shower,plate/bowl,spoon/fork,cup/glass,fridge/freezer,fan/cooler,key/lock,clock/watch,bottle/flask,mat/carpet'],
  ['food', 'Indian Food & Snacks', '♨', 'idli/dosa,roti/paratha,poha/upma,samosa/kachori,pakora/vada,jalebi/gulab jamun,laddu/barfi,biryani/pulao,dal/sambar,chutney/pickle,curd/raita,paneer/cheese,puri/bhatura,papad/chips,chai/coffee,lassi/buttermilk'],
  ['travel', 'Travel & Transport', '↗', 'bus/train,auto rickshaw/taxi,metro/local train,bicycle/scooter,car/van,truck/tractor,boat/ship,plane/helicopter,platform/bus stop,ticket/pass,driver/conductor,suitcase/backpack,bridge/flyover,road/highway,station/airport,map/guidebook'],
  ['sports', 'Sports & Games', '✦', 'bat/racket,cricket/baseball,football/volleyball,badminton/tennis,kabaddi/wrestling,carrom/chess,ludo/snakes and ladders,dice/playing cards,kite/balloon,skipping rope/hula hoop,marathon/relay,goalkeeper/defender,bowler/fielder,umpire/referee,score/record,medal/trophy'],
  ['school', 'School Days', '✎', 'pen/pencil,eraser/sharpener,notebook/textbook,marker/chalk,blackboard/whiteboard,ruler/compass,school bag/lunch box,desk/bench,teacher/principal,classroom/library,homework/project,test/quiz,marks/grades,timetable/calendar,recess/lunch break,uniform/sports kit'],
  ['festivals', 'Festivals & Celebrations', '✺', 'diya/candle,rangoli/flower decoration,diwali/holi,eid/christmas,onam/pongal,garland/bouquet,card/gift,colour powder/water balloon,firecracker/sparkler,drum/dhol,mela/carnival,parade/procession,wedding/reception,stage/dance floor,fairy lights/lantern,cake/cupcake'],
  ['market', 'Shopping & Market', '◇', 'market/mall,shop/stall,basket/trolley,shopping bag/cloth bag,cash/card,coin/note,wallet/purse,price tag/label,bill/receipt,discount/coupon,shopkeeper/cashier,customer/seller,queue/counter,parcel/packet,swap/return,sale/offer'],
  ['fruits', 'Fruits & Vegetables', '❋', 'mango/papaya,apple/pear,orange/sweet lime,pineapple/jackfruit,banana/raw banana,watermelon/muskmelon,grapes/raisins,guava/pomegranate,potato/sweet potato,onion/garlic,carrot/beetroot,peas/beans,cabbage/cauliflower,spinach/methi,brinjal/capsicum,cucumber/radish'],
  ['animals', 'Animals & Birds', '♧', 'dog/cat,cow/buffalo,goat/sheep,horse/donkey,lion/tiger,leopard/cheetah,elephant/rhino,monkey/langur,rat/mouse,crocodile/alligator,turtle/tortoise,crow/pigeon,parrot/myna,duck/goose,hen/peacock,bee/wasp'],
  ['nature', 'Nature & Weather', '☀', 'sun/moon,cloud/fog,rain/drizzle,thunder/lightning,wind/breeze,monsoon/winter,dew/frost,river/stream,lake/pond,sea/ocean,hill/mountain,forest/jungle,beach/desert,soil/sand,stone/pebble,flower/leaf'],
  ['clothes', 'Clothes & Accessories', '◈', 'shirt/t-shirt,jeans/trousers,shorts/track pants,saree/lehenga,kurta/shirt,dupatta/scarf,shawl/blanket,sweater/jacket,cap/hat,slippers/sandals,shoes/socks,belt/tie,button/zip,bangle/bracelet,ring/earring,spectacles/sunglasses'],
  ['movies', 'Movies & TV', '▷', 'film/serial,comedy/drama,actor/dancer,director/producer,hero/villain,cartoon/puppet,trailer/teaser,scene/episode,script/dialogue,camera/tripod,set/stage,costume/makeup,song/background music,cinema/tv,remote/controller,news/interview'],
];

const work = [
  ['software', 'Software & IT', '⌘', 'branch/fork,cache/cookie,class/object,server/router,bug/incident,queue/stack,variable/constant,compiler/interpreter,database/spreadsheet,library/framework,patch/update,firewall/proxy,commit/push,terminal/editor,thread/process,backup/snapshot'],
  ['design', 'Design', '✦', 'wireframe/mockup,serif/sans serif,logo/icon,gradient/texture,margin/padding,grid/guides,contrast/saturation,tint/shade,prototype/storyboard,outline/fill,palette/swatch,collage/mood board,leading/kerning,alignment/balance,illustration/photograph,vector/raster'],
  ['marketing', 'Marketing', '↗', 'campaign/promotion,brand/product,click/impression,lead/prospect,newsletter/blog,tagline/slogan,segment/persona,reach/engagement,affiliate/sponsor,funnel/journey,survey/focus group,launch/teaser,retention/loyalty,brief/pitch,headline/caption,conversion/registration'],
  ['finance', 'Finance', '◈', 'invoice/receipt,revenue/profit,stocks/bonds,asset/liability,loan/lease,interest/dividend,budget/forecast,debit/credit,equity/capital,audit/review,expense/cost,merger/acquisition,broker/adviser,margin/markup,deposit/withdrawal,pension/savings'],
  ['people', 'People & HR', '◎', 'onboarding/orientation,hire/promotion,recruiter/interviewer,benefits/perks,salary/bonus,resume/cover letter,mentor/coach,intern/apprentice,training/workshop,policy/handbook,feedback/review,reference/referral,vacation/sabbatical,shift/schedule,retention/engagement,team/department'],
  ['operations', 'Operations', '⊞', 'inventory/catalog,warehouse/depot,vendor/supplier,shipment/delivery,dispatch/pickup,route/schedule,batch/lot,pallet/crate,barcode/label,checklist/procedure,inspection/audit,stockroom/showroom,lead time/cycle time,capacity/throughput,return/exchange,order/request'],
];

const themedPacks = Object.entries({ everyday, work }).flatMap(([group, categories]) =>
  categories.map(([id, name, icon, words]) =>
    [id, { id, name, icon, group, pairs: words.split(',').map(pair => pair.split('/')) }]));

const random = {
  id: 'random',
  name: 'Random',
  icon: '↻',
  group: 'everyday',
  pairs: themedPacks.flatMap(([, pack]) => pack.group === 'everyday' ? pack.pairs : []),
};

export const packs = new Map([[random.id, random], ...themedPacks]);
