# ⚡️ The Power Scoreboard

A handy electricity scoreboard for the United States.

**Website:** https://octavisemonin.github.io/power-scoreboard/ (once GitHub Pages is turned on, see below)

### How it works

- `scripts/build_data.py` downloads the EIA-860M spreadsheets and boils them down to small JSON files in `site/data/`.
- `site/` is a plain static website that reads those files. It has no build step and no dependencies.
- `.github/workflows/site.yml` checks EIA daily, saves any new month, and publishes the site.

To turn on publishing, go to Settings > Pages and set Source to "GitHub Actions". Then run the "Update data and publish site" workflow from the Actions tab.

### Run the website on your own machine

```
$ python -m http.server -d site
```

Then open http://localhost:8000. To refresh the data first:

```
$ pip install -r scripts/requirements.txt
$ python scripts/build_data.py
```

## Original Streamlit app

[![Open in Streamlit](https://static.streamlit.io/badges/streamlit_badge_black_white.svg)](https://power-scoreboard.streamlit.app/)

### How to run it on your own machine

1. Install the requirements

   ```
   $ pip install -r requirements.txt
   ```

2. Run the app

   ```
   $ streamlit run streamlit_app.py
   ```
