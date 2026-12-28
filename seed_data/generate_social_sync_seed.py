#!/usr/bin/env python3
"""Generate deterministic synthetic JSON seed data for the Social Sync demo.

Run: python generate_social_sync_seed.py [output_directory]
All records are fictional. The stable IDs make the files reproducible and
preserve all declared foreign-key relationships across the split files.
"""
from __future__ import annotations

import json
import random
import sys
from datetime import date, datetime, time, timedelta, timezone
from pathlib import Path

RNG = random.Random(20261204)
TODAY = date(2026, 12, 4)
START = TODAY - timedelta(days=364)
OUT = Path(sys.argv[1]) if len(sys.argv) > 1 else Path(__file__).parent

PLATFORMS = [
    ("instagram", "Instagram", "social", "#E4405F"), ("tiktok", "TikTok", "social", "#111111"),
    ("youtube", "YouTube", "video", "#FF0000"), ("x", "X", "social", "#222222"),
    ("facebook", "Facebook", "social", "#1877F2"), ("reddit", "Reddit", "forum", "#FF4500"),
    ("linkedin", "LinkedIn", "professional", "#0A66C2"), ("pinterest", "Pinterest", "visual", "#BD081C"),
    ("threads", "Threads", "social", "#333333"), ("twitch", "Twitch", "streaming", "#9146FF"),
    ("snapchat", "Snapchat", "social", "#FFFC00"), ("discord", "Discord", "community", "#5865F2"),
    ("telegram", "Telegram", "messaging", "#229ED9"), ("whatsapp", "WhatsApp", "messaging", "#25D366"),
    ("mastodon", "Mastodon", "federated", "#6364FF"), ("bluesky", "Bluesky", "social", "#1185FE"),
    ("tumblr", "Tumblr", "blogging", "#35465C"), ("medium", "Medium", "publishing", "#000000"),
    ("substack", "Substack", "publishing", "#FF6719"), ("quora", "Quora", "qa", "#B92B27"),
    ("hackernews", "Hacker News", "forum", "#FF6600"), ("producthunt", "Product Hunt", "community", "#DA552F"),
    ("behance", "Behance", "creative", "#1769FF"), ("dribbble", "Dribbble", "creative", "#EA4C89"),
    ("github", "GitHub", "developer", "#24292F"), ("stack_overflow", "Stack Overflow", "developer", "#F48024"),
    ("google_reviews", "Google Reviews", "reviews", "#4285F4"), ("trustpilot", "Trustpilot", "reviews", "#00B67A"),
    ("yelp", "Yelp", "reviews", "#D32323"), ("podcasts", "Podcasts", "audio", "#7B2FBE"),
]
CITY_POOL = [
    ("US", "United States", "North America", "America/New_York", ["New York", "Los Angeles", "Chicago", "Austin", "Seattle", "Miami", "Boston", "Denver", "Atlanta", "Portland"]),
    ("CA", "Canada", "North America", "America/Toronto", ["Toronto", "Vancouver", "Montreal", "Calgary", "Ottawa", "Quebec City"]),
    ("GB", "United Kingdom", "Europe", "Europe/London", ["London", "Manchester", "Birmingham", "Bristol", "Edinburgh", "Glasgow"]),
    ("IN", "India", "Asia", "Asia/Kolkata", ["Mumbai", "Delhi", "Bengaluru", "Hyderabad", "Chennai", "Pune", "Kolkata", "Ahmedabad"]),
    ("AU", "Australia", "Oceania", "Australia/Sydney", ["Sydney", "Melbourne", "Brisbane", "Perth", "Adelaide"]),
    ("DE", "Germany", "Europe", "Europe/Berlin", ["Berlin", "Munich", "Hamburg", "Cologne", "Frankfurt"]),
    ("FR", "France", "Europe", "Europe/Paris", ["Paris", "Lyon", "Marseille", "Toulouse", "Nice"]),
    ("BR", "Brazil", "South America", "America/Sao_Paulo", ["São Paulo", "Rio de Janeiro", "Brasília", "Curitiba"]),
    ("JP", "Japan", "Asia", "Asia/Tokyo", ["Tokyo", "Osaka", "Kyoto", "Yokohama", "Sapporo"]),
    ("SG", "Singapore", "Asia", "Asia/Singapore", ["Singapore"]),
    ("ZA", "South Africa", "Africa", "Africa/Johannesburg", ["Johannesburg", "Cape Town", "Durban", "Pretoria"]),
    ("MX", "Mexico", "North America", "America/Mexico_City", ["Mexico City", "Guadalajara", "Monterrey", "Puebla"]),
]
TOPICS = ["AI assistants", "sustainable packaging", "creator economy", "remote work", "smart home", "plant-based food", "electric mobility", "digital wellness", "indie games", "climate tech", "personal finance", "wearable health", "live commerce", "privacy tools", "travel planning", "urban gardening", "open source", "streaming culture", "coffee trends", "circular fashion"]
BRANDS = ["Northstar Labs", "Morrow & Finch", "Brightside Market", "Orbit Mobile", "Evergreen Home", "Daybreak Coffee", "Common Thread", "Cloud Harbor", "Wildwood Foods", "Studio Juniper", "Lumen Audio", "Fieldnote", "Aster Works", "Good Current", "Sunday Supply"]
FIRST = ["Avery", "Jordan", "Morgan", "Riley", "Casey", "Taylor", "Jamie", "Cameron", "Quinn", "Sasha", "Maya", "Arjun", "Priya", "Noah", "Leila", "Ethan", "Zoe", "Mateo", "Amara", "Hana", "Theo", "Nina", "Kai", "Elena", "Sam"]
LAST = ["Bennett", "Kim", "Patel", "Reed", "Nguyen", "Morgan", "Shah", "Brooks", "Singh", "Rivera", "Park", "Carter", "Diaz", "Chen", "Foster", "Wright", "Okafor", "Silva", "Ito", "Dubois"]
TEMPLATES = [
    "Tried {brand}'s new {topic} feature this week. The setup was smoother than expected, though the help page could use clearer examples.",
    "Our team has been comparing {topic} options. {brand} has a thoughtful approach, but I want to see how it holds up over time.",
    "A small win: {brand} made {topic} feel less complicated. The details matter, and this one got most of them right.",
    "Is anyone else watching the conversation around {topic}? There is a lot of excitement, plus a few fair questions about access and privacy.",
    "Weekend note: I tested {brand} alongside my usual workflow for {topic}. It saved a few steps; still keeping an eye on reliability.",
    "The latest {topic} launch from {brand} looks promising. Would love better accessibility controls and more transparent release notes.",
    "Not every trend needs another app, but {topic} has a real use case when the design stays simple. Nice work from the community today!",
    "Quick question for folks following {topic}: what would make you trust a new product in this space? Asking for a research project.",
    "The conversation about {topic} is moving fast. A useful reminder that good support and honest pricing are part of the product.",
    "Saw a demo of {brand}'s take on {topic} at a local meetup. Clever idea, still early, and the feedback session was refreshingly candid.",
]
TAGS = ["#productdesign", "#techcommunity", "#creatoreconomy", "#buildinpublic", "#sustainability", "#digitalculture", "#smallbusiness", "#innovation", "#communityfeedback", "#weekendreads"]
THREAT_TYPES = ["misinformation", "brand_impersonation", "phishing", "data_privacy", "service_outage", "product_safety", "scam_offer", "coordinated_spam"]
THREAT_TEXT = [
    "Several newly created accounts are sharing an unverified claim about {brand}; the posts use near-identical wording.",
    "A lookalike profile is using {brand}'s name and logo to promote a suspicious giveaway link.",
    "Users report a message asking them to confirm account details through a domain unrelated to {brand}.",
    "A thread raises questions about how {brand} handles location and analytics data; request a clear public explanation.",
    "Multiple customers describe delayed responses after a service interruption involving {brand}; frustration is increasing.",
    "A review alleges a quality issue with a recently released {topic} item; verify the details and check for similar reports.",
    "An unusually high volume of posts repeats a discount code for {brand} that does not appear on official channels.",
    "A cluster of low-activity accounts is flooding replies to {brand} with repetitive promotional links.",
]

def iso_day(offset: int) -> str:
    return (START + timedelta(days=offset)).isoformat()

def iso_stamp(offset: int, hour: int | None = None) -> str:
    day = START + timedelta(days=offset)
    return datetime.combine(day, time(hour if hour is not None else RNG.randrange(24), RNG.randrange(60)), tzinfo=timezone.utc).isoformat().replace("+00:00", "Z")

def slug(s: str) -> str:
    return "-".join(s.lower().replace("&", "and").replace("'", "").split())

def write(name: str, rows: list[dict]) -> None:
    (OUT / name).write_text(json.dumps(rows, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")

def main() -> None:
    OUT.mkdir(parents=True, exist_ok=True)
    platforms = [{"id": f"plt_{i+1:03}", "slug": slug(slugv), "name": name, "category": cat, "brand_color": color, "is_active": True, "created_at": iso_stamp(RNG.randrange(0, 250), 12)} for i,(slugv,name,cat,color) in enumerate(PLATFORMS)]
    locs=[]
    for code,country,region,tz,cities in CITY_POOL:
        for city in cities:
            locs.append({"id": f"loc_{len(locs)+1:03}", "city": city, "country": country, "country_name": country, "region": region, "timezone": tz, "latitude": round(RNG.uniform(-55, 65), 5), "longitude": round(RNG.uniform(-150, 150), 5), "created_at": iso_stamp(RNG.randrange(0, 300), 12)})
    # 80 distinct synthetic locations: fill the remaining records with districts/metros.
    suffixes=["Metro", "North", "Central", "Harbor", "West", "East", "Heights", "Riverside", "Old Town", "South"]
    while len(locs)<80:
        code,country,region,tz,cities=CITY_POOL[(len(locs)*7)%len(CITY_POOL)]
        base=cities[(len(locs)*3)%len(cities)]; city=f"{base} {suffixes[(len(locs)*5)%len(suffixes)]}"
        locs.append({"id":f"loc_{len(locs)+1:03}","city":city,"country":code,"country_name":country,"region":region,"timezone":tz,"latitude":round(RNG.uniform(-55,65),5),"longitude":round(RNG.uniform(-150,150),5),"created_at":iso_stamp(RNG.randrange(0,300),12)})
    locs=locs[:80]
    write("platforms.json",platforms); write("locations.json",locs)
    trends=[]
    for i in range(80):
        topic=TOPICS[i%len(TOPICS)]; brand=BRANDS[(i*7)%len(BRANDS)]; offset=RNG.randrange(0,365)
        trends.append({"id":f"trd_{i+1:04}","name":topic if i%3 else f"{brand} {topic}","topic":topic,"hashtag":RNG.choice(TAGS),"platform_id":f"plt_{RNG.randrange(1,31):03}","location_id":f"loc_{RNG.randrange(1,81):03}","volume":RNG.randint(25,250000),"growth_percent":round(RNG.uniform(-35,420),2),"sentiment_score":round(RNG.uniform(-1,1),3),"status":RNG.choices(["emerging","rising","peak","cooling"],[35,35,15,15])[0],"first_seen_at":iso_stamp(offset),"last_seen_at":iso_stamp(min(364,offset+RNG.randrange(0,30))),"created_at":iso_stamp(offset)})
    write("trends.json",trends)
    predictions=[]
    for i,t in enumerate(trends):
        offset=RNG.randrange(0,340); horizon=RNG.choice([7,14,30,60,90]); predicted=round(RNG.uniform(15,98),1)
        predictions.append({"id":f"prd_{i+1:04}","trend_id":t["id"],"platform_id":t["platform_id"],"location_id":t["location_id"],"prediction_type":RNG.choice(["trend_growth","virality","sentiment_shift","volume_forecast"]),"predicted_value":round(RNG.uniform(0,100000),2),"confidence":predicted/100,"direction":RNG.choices(["up","stable","down"],[55,25,20])[0],"horizon_days":horizon,"model_version":RNG.choice(["socialpulse-2.1","socialpulse-2.2","socialpulse-3.0"]),"generated_at":iso_stamp(offset),"target_date":(START+timedelta(days=min(364,offset+horizon))).isoformat(),"explanation":f"Forecast combines recent mention volume, engagement velocity, and sentiment for {t['topic']}."})
    write("predictions.json",predictions)
    posts=[]
    for i in range(800):
        tr=trends[(i*13+RNG.randrange(0,80))%80]; brand=BRANDS[(i*11)%len(BRANDS)]; topic=tr["topic"]
        body=RNG.choice(TEMPLATES).format(brand=brand,topic=topic)
        if i in (0,211,507): body += " It’s a thoughtful step—let’s keep the conversation open 🙂"
        if i in (19,333): body += "\n\nMore notes after the next release."
        eng=max(0,int(RNG.lognormvariate(3.3,1.15)))
        p={"id":f"pst_{i+1:05}","platform_id":f"plt_{RNG.randrange(1,31):03}","location_id":f"loc_{RNG.randrange(1,81):03}","trend_id":tr["id"] if i%13 else None,"author_name":f"{RNG.choice(FIRST)} {RNG.choice(LAST)}","author_handle":f"@{slug(RNG.choice(FIRST)+RNG.choice(LAST))}{RNG.randrange(1,9999)}","text":body,"language":RNG.choices(["en","es","fr","hi","pt","de","ja"],[70,7,5,6,4,4,4])[0],"sentiment":RNG.choices(["positive","neutral","negative"],[43,38,19])[0],"published_at":iso_stamp(RNG.randrange(365)),"likes":eng,"comments":max(0,int(eng*RNG.uniform(.02,.22))),"shares":max(0,int(eng*RNG.uniform(.01,.12))),"hashtags":RNG.sample(TAGS,k=RNG.randrange(0,4)),"permalink":f"https://example.invalid/{slug(brand)}/posts/{i+1:05}","is_flagged":False,"created_at":iso_stamp(RNG.randrange(365))}
        if i%29==0: p["author_handle"]=None
        if i%41==0: p["hashtags"]=[]
        posts.append(p)
    for part in range(4): write(f"posts_part{part+1}.json",posts[part*200:(part+1)*200])
    threats=[]
    for i in range(500):
        tr=trends[(i*17+RNG.randrange(80))%80]; kind=THREAT_TYPES[i%len(THREAT_TYPES)]; offset=RNG.randrange(365)
        risk=RNG.choices(["low","medium","high","critical"],[32,42,21,5])[0]
        threat={"id":f"tht_{i+1:05}","type":kind,"title":kind.replace("_"," ").title()+f" signal for {BRANDS[(i*3)%len(BRANDS)]}","description":THREAT_TEXT[THREAT_TYPES.index(kind)].format(brand=BRANDS[(i*3)%len(BRANDS)],topic=tr["topic"]),"platform_id":f"plt_{RNG.randrange(1,31):03}","location_id":f"loc_{RNG.randrange(1,81):03}","trend_id":tr["id"] if i%6 else None,"post_id":f"pst_{RNG.randrange(1,801):05}" if i%4 else None,"severity":risk,"confidence":round(RNG.uniform(.51,.99),2),"status":RNG.choices(["open","investigating","mitigated","dismissed"],[32,28,29,11])[0],"detected_at":iso_stamp(offset),"updated_at":iso_stamp(min(364,offset+RNG.randrange(0,22))),"assigned_to":None if i%9==0 else f"analyst{(i%12)+1:02}@example.test","source_url":f"https://example.invalid/signals/{i+1:05}","created_at":iso_stamp(offset)}
        threats.append(threat)
    write("threats_part1.json",threats[:250]); write("threats_part2.json",threats[250:])
    print(f"Generated 30 platforms, 80 locations, 80 trends, 80 predictions, 800 posts, 500 threats in {OUT}")

if __name__ == "__main__": main()
