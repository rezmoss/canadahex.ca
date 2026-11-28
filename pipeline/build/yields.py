"""The game-concept → real-data mapping, in one place.

Each yield is defined once here and exported to the browser, so the UI and the Almanac always describe exactly what
was computed. Gold is GDP (Statistics Canada, current Canadian dollars); the other yields count employed residents by
industry sector (2021 Census, NAICS 2017), counted where they live.
"""

from __future__ import annotations

INDUSTRY_LABELS = {
    "agriculture": "Agriculture, forestry, fishing & hunting",
    "mining": "Mining, quarrying, oil & gas",
    "construction": "Construction",
    "manufacturing": "Manufacturing",
    "wholesale": "Wholesale trade",
    "retail": "Retail trade",
    "transportation": "Transportation & warehousing",
    "utilities": "Utilities",
    "information": "Information & cultural industries",
    "finance": "Finance & insurance",
    "real_estate": "Real estate",
    "professional": "Professional, scientific & technical",
    "management": "Management of companies",
    "admin": "Administrative & waste services",
    "education": "Educational services",
    "health": "Health care & social assistance",
    "arts": "Arts, entertainment & recreation",
    "accommodation": "Accommodation & food services",
    "other": "Other services",
    "public_admin": "Public administration",
}
# Statistics Canada reports GDP by industry with the same NAICS sectors, public administration included.
GDP_INDUSTRIES = dict(INDUSTRY_LABELS)

CENSUS = "2021 Census, employed labour force"
YIELDS = [
    {"key": "food", "icon": "y-food", "emoji": "🌾", "label": "Food", "color": "#7fbf3f", "unit": "workers",
     "industries": ["agriculture"],
     "description": f"Workers in agriculture, forestry, fishing & hunting, counted where they live ({CENSUS})."},
    {"key": "production", "icon": "y-production", "emoji": "⚙️", "label": "Production", "color": "#d9823b", "unit": "workers",
     "industries": ["manufacturing", "construction", "mining"],
     "description": f"Workers in manufacturing, construction, and mining, quarrying, oil & gas, counted where they live ({CENSUS})."},
    {"key": "gold", "icon": "y-gold", "emoji": "💰", "label": "Gold", "color": "#f2c94c", "unit": "usd", "industries": [],
     "description": "Gross domestic product at basic prices per year, in current Canadian dollars (Statistics Canada "
     "table 36-10-0468 for the 41 census metropolitan areas). Census agglomerations have no published GDP: theirs is "
     "estimated (≈) as their share of the employed residents of their province outside the CMAs, times that "
     "remainder's GDP (the whole province's GDP in Prince Edward Island and the territories, which have no CMA)."},
    {"key": "science", "icon": "y-science", "emoji": "🔬", "label": "Science", "color": "#4fa3e0", "unit": "workers",
     "industries": ["professional", "information"],
     "description": f"Workers in professional, scientific & technical services and in information & cultural industries, "
     f"counted where they live ({CENSUS})."},
    {"key": "culture", "icon": "y-culture", "emoji": "🎭", "label": "Culture", "color": "#b07ce0", "unit": "workers",
     "industries": ["arts"],
     "description": f"Workers in arts, entertainment & recreation, counted where they live ({CENSUS})."},
]


def economy(rec: dict, gdp: dict | None = None) -> dict:
    """Yields + economic profile for one census geography (statcan_census profile), plus optional GDP.
    `gdp` is {"total": cad|None, "year": int, "by_industry": {key: cad|None} | None, "estimated": [...] | None}."""
    jobs = {k: (int(rec["jobs"][k]) if rec.get("jobs", {}).get(k) is not None else None) for k in INDUSTRY_LABELS}
    gdp = gdp or {}
    yields = {}
    for y in YIELDS:
        if y["key"] == "gold":
            yields["gold"] = gdp.get("total")
        else:
            vals = [jobs[k] for k in y["industries"]]
            yields[y["key"]] = None if any(v is None for v in vals) else sum(vals)
    return {
        "population": rec.get("population"),
        "yields": yields,
        "jobs": jobs,
        "employed": rec.get("employed") if rec.get("employed") is not None else rec.get("workers"),
        "median_income": rec.get("median_income"),
        "median_rent": rec.get("median_rent"),
        "home_value": rec.get("home_value"),  # median owner-estimated dwelling value (98-10-0256), CMAs/CAs and provinces
        "homeownership": rec.get("homeownership"),
        "land_km2": rec.get("land_km2"),
        "unemployment": rec.get("unemployment"),
        "rent_burden": rec.get("rent_burden"),
        "gdp": gdp.get("total"),
        "gdp_year": gdp.get("year"),
        "gdp_by_industry": gdp.get("by_industry"),
        "gdp_undisclosed": None,
        "gdp_estimated": gdp.get("estimated"),
    }
