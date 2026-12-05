# סל זול – השוואת מחירי סופר

אפליקציית ווב (PWA) לאייפון: רשימת קניות, השוואת מחיר הסל בסניפים הקרובים, חיסכון לעומת הסופר הקבוע, ומבצעים.

- `build_data.py` מוריד כל יום את קבצי PriceFull/PromoFull שהרשתות מפרסמות לפי חוק שקיפות המחירים (בעזרת `il-supermarket-scraper`) עבור הסניפים באזור שמוגדר ב-`config.json`.
- `.github/workflows/update.yml` מריץ אותו פעמיים ביום ומפרסם ל-GitHub Pages.
- `site/` היא האפליקציה עצמה. המיקום ורשימת הקניות נשמרים רק בטלפון.

הרצה מקומית: `pip install -r requirements.txt && python build_data.py --out site/data` ואז `python -m http.server -d site`.
