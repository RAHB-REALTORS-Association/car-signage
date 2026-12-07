# CAR Signage

A browser tool that turns a list of names into a two-colour Bambu Studio 3MF project. Choose the Cornerstone tagline or split-colour style. The split-colour layout adjusts the panel widths and surname alignment to fit the lettering.

## Run it

```bash
npm ci
npm run dev
```

Open the local URL, paste one name per line, and click **Generate 3MF**. The app uses the bundled H2D profile, places up to three 275 × 80 mm signs on each plate, and assigns blue to extruder 1 and white to extruder 2.

Open the downloaded file in Bambu Studio and use **Slice all plates** before printing.

The browser uses locally installed Futura when available, with Trebuchet MS and Arial as fallbacks. Use a device with Futura installed for the intended lettering. Names and exported models are processed in the browser.

## Docker

```bash
docker build -t car-signage .
docker run --rm -p 8080:8080 car-signage
```

The container serves the app on port 8080.
