"""Generates db/seed.sql: a SAMPLE catalog so the store works end to end.

Every product is marked is_sample=1 with placeholder prices. Replace it with
your suppliers' feeds (their prices, photos and stock) once accounts are approved.
Run: python3 db/make_seed.py > db/seed.sql
"""
import json
import re

P = [
    # department, category, name, brand, mpn, replaces, fits, specs, oem, price
    ("hvac", "Condenser fan motor", "Condenser fan motor 1/4 HP 208-230V 1075 RPM", "Genteq", "3203HS", "Various Carrier and Goodman condenser motors", "Residential condensers 1.5-3 ton",
     {"HP": "1/4", "Voltage": "208-230V", "RPM": "1075", "Rotation": "CCW", "Frame": "48"}, 1, 18900),
    ("hvac", "Condenser fan motor", "Universal condenser fan motor 1/4 HP 208-230V reversible", "Compatible", "UCM-14-230", "Fasco 3228, US Motors 1860", "Most 1/4 HP residential condensers",
     {"HP": "1/4", "Voltage": "208-230V", "RPM": "1075", "Rotation": "Reversible", "Frame": "48"}, 0, 14900),
    ("hvac", "Condenser fan motor", "Condenser fan motor 1/3 HP 208-230V 1075 RPM", "Compatible", "UCM-13-230", "Century EM3729F, Fasco 3729", "Residential condensers 3-5 ton",
     {"HP": "1/3", "Voltage": "208-230V", "RPM": "1075", "Rotation": "CCW", "Frame": "48"}, 0, 16900),
    ("hvac", "Blower motor", "PSC blower motor 1/2 HP 115V 4-speed", "Compatible", "BM-12-115", "Fasco D701, Century FDL1036", "Furnaces and air handlers",
     {"HP": "1/2", "Voltage": "115V", "RPM": "1075", "Speeds": "4"}, 0, 17900),
    ("hvac", "Run capacitor", "Dual run capacitor 45+5 uF 440/370V round", "Titan Pro", "TRCFD455", "Carrier P291-4554RS, Goodman CAP050450440RT", "AC condensers using 45/5 uF",
     {"uF": "45+5", "Voltage": "440/370V", "Shape": "Round"}, 1, 3499),
    ("hvac", "Run capacitor", "Dual run capacitor 35+5 uF 440/370V round", "Compatible", "DRC-355", "Carrier P291-3554RS", "AC condensers using 35/5 uF",
     {"uF": "35+5", "Voltage": "440/370V", "Shape": "Round"}, 0, 2499),
    ("hvac", "Run capacitor", "Run capacitor 5 uF 370/440V", "Compatible", "RC-5", "Most 1/6-1/4 HP fan motors", "Condenser and blower fan motors",
     {"uF": "5", "Voltage": "370/440V", "Shape": "Oval"}, 0, 1299),
    ("hvac", "Contactor", "Contactor 2-pole 30A 24V coil", "Compatible", "CT-2P30", "Most residential AC contactors", "Residential condensers",
     {"Poles": "2", "Amps": "30A", "Coil": "24V"}, 0, 2999),
    ("hvac", "Hard start kit", "Hard start kit for compressors up to 5 ton", "Supco", "SPP6", "5-2-1 style kits", "Residential compressors",
     {"Capacity": "Up to 5 ton", "Voltage": "208-240V"}, 1, 4499),
    ("hvac", "Transformer", "Control transformer 120/208/240V to 24V 40VA", "Compatible", "TR-40VA", "Most furnace control transformers", "Furnaces and air handlers",
     {"Primary": "120/208/240V", "Secondary": "24V", "VA": "40"}, 0, 2799),
    ("hvac", "Defrost control board", "Universal heat pump defrost control board", "ICM", "ICM-UDEFROST", "Many OEM defrost boards", "Residential heat pumps",
     {"Type": "Universal", "Voltage": "24V"}, 1, 14900),
    ("hvac", "Reversing valve coil", "Reversing valve solenoid coil 24V", "Compatible", "RVC-24", "Common heat pump reversing valve coils", "Residential heat pumps",
     {"Voltage": "24V"}, 0, 3999),
    ("hvac", "Thermostat", "Non-programmable thermostat, heat/cool", "Honeywell Home", "RTH111B", "", "Most single-stage systems",
     {"Type": "Non-programmable", "Stages": "1H/1C"}, 1, 2999),
    ("hvac", "Heat pump stand", "Heat pump / mini-split snow stand 18 in", "Compatible", "HPS-18", "", "Outdoor units up to 36k BTU",
     {"Height": "18 in", "Material": "Powder-coated steel"}, 0, 12900),
    ("hvac", "Condensate pump", "Condensate pump 115V with safety switch", "Little Giant", "VCMA-15ULS", "", "Furnaces, AC and dehumidifiers",
     {"Voltage": "115V", "Tank": "0.5 gal", "Safety switch": "Yes"}, 1, 10900),
    ("appliance", "Dryer heating element", "Dryer heating element 5400W", "Compatible", "DHE-5400", "Whirlpool 279838, 3387747", "Many Whirlpool, Kenmore and Maytag dryers",
     {"Watts": "5400W", "Voltage": "240V"}, 0, 3999),
    ("appliance", "Dryer thermal fuse", "Dryer thermal fuse", "Compatible", "DTF-3392519", "Whirlpool 3392519", "Many Whirlpool and Kenmore dryers",
     {"Type": "Thermal fuse"}, 0, 999),
    ("appliance", "Washer drain pump", "Washer drain pump", "Compatible", "WDP-280187", "Whirlpool 280187", "Many front-load washers",
     {"Voltage": "120V"}, 0, 4999),
    ("appliance", "Fridge defrost thermostat", "Refrigerator defrost thermostat", "Compatible", "RDT-WR50X10068", "GE WR50X10068", "Many GE refrigerators",
     {"Type": "Bi-metal thermostat"}, 0, 2499),
    ("appliance", "Oven bake element", "Oven bake element", "Compatible", "OBE-WB44T10011", "GE WB44T10011", "Many GE ranges",
     {"Watts": "2585W", "Voltage": "240V"}, 0, 4499),
    ("auto", "Brake pads", "Ceramic front brake pads", "Compatible", "BP-D1210", "", "Select 2012-2019 compact cars (check fitment)",
     {"Position": "Front", "Material": "Ceramic"}, 0, 5499),
    ("auto", "Cabin air filter", "Cabin air filter", "Compatible", "CAF-CF10285", "", "Select 2013-2022 vehicles (check fitment)",
     {"Type": "Particulate"}, 0, 1999),
    ("auto", "Engine air filter", "Engine air filter", "Compatible", "EAF-CA10755", "", "Select 2014-2021 vehicles (check fitment)",
     {"Type": "Panel"}, 0, 2499),
    ("auto", "Wiper blades", "Wiper blade set 22 in + 18 in", "Compatible", "WB-2218", "", "Many cars and SUVs (check fitment)",
     {"Sizes": "22 in + 18 in", "Type": "Beam"}, 0, 2999),
    ("water", "Fridge water filter", "Refrigerator water filter (NSF 42/53 certified)", "Compatible", "FWF-EDR1RXD1", "EveryDrop EDR1RXD1, Whirlpool 4396395", "Many Whirlpool, Maytag and KitchenAid fridges",
     {"Certification": "NSF/ANSI 42, 53", "Life": "6 months"}, 0, 3499),
    ("water", "Fridge water filter", "Refrigerator water filter (NSF 42/53 certified)", "Compatible", "FWF-LT1000P", "LG LT1000P", "Many LG fridges",
     {"Certification": "NSF/ANSI 42, 53", "Life": "6 months"}, 0, 3499),
    ("water", "Under-sink cartridge", "Under-sink sediment cartridge 10 in, 5 micron (2-pack)", "Compatible", "USC-10-5", "", "Standard 10 in housings",
     {"Size": "10 x 2.5 in", "Micron": "5", "Pack": "2"}, 0, 1899),
    ("water", "Whole-house cartridge", "Whole-house carbon cartridge 20 in", "Compatible", "WHC-20", "", "Standard 20 in big blue housings",
     {"Size": "20 x 4.5 in", "Type": "Carbon block"}, 0, 5999),
]


def slugify(s):
    return re.sub(r"[^a-z0-9]+", "-", s.lower()).strip("-")


def q(v):
    if v is None:
        return "NULL"
    if isinstance(v, int):
        return str(v)
    return "'" + str(v).replace("'", "''") + "'"


out = ["-- GENERATED by db/make_seed.py. SAMPLE data: replace with supplier feeds."]
for i, (dept, cat, name, brand, mpn, rep, fits, specs, oem, price) in enumerate(P, start=1):
    sku = f"PN-{i:05d}"
    slug = slugify(f"{name}-{mpn}")
    specs_json = json.dumps(specs, ensure_ascii=False)
    desc = f"{name}. " + (f"Replaces {rep}. " if rep else "") + f"Fits: {fits}. Check the specs on your old part before ordering."
    out.append(
        "INSERT INTO products (id, sku, slug, department, category, name, brand, mpn, replaces, fits, specs, description, oem, price_cents, supplier, is_sample) VALUES "
        f"({i}, {q(sku)}, {q(slug)}, {q(dept)}, {q(cat)}, {q(name)}, {q(brand)}, {q(mpn)}, {q(rep)}, {q(fits)}, {q(specs_json)}, {q(desc)}, {oem}, {price}, 'SAMPLE', 1);"
    )
    specs_text = " ".join(f"{k} {v}" for k, v in specs.items())
    # Index part numbers also without punctuation so "P291 4554" finds "P291-4554RS".
    glued = [re.sub(r"[^A-Za-z0-9]", "", w) for item in rep.split(",") for w in item.split() if re.search(r"\d", w)]
    rep_index = rep + " " + " ".join(glued)
    mpn_index = mpn + " " + re.sub(r"[^A-Za-z0-9]", "", mpn)
    out.append(
        "INSERT INTO products_fts (rowid, sku, name, brand, mpn, replaces, fits, category, specs_text) VALUES "
        f"({i}, {q(sku)}, {q(name)}, {q(brand)}, {q(mpn_index)}, {q(rep_index)}, {q(fits)}, {q(cat)}, {q(specs_text)});"
    )
print("\n".join(out))
