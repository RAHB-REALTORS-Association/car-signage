# CAR Signage

A browser tool that turns a list of names into a two-colour Bambu Studio 3MF project. Choose the Cornerstone tagline or split-colour style. The split-colour layout adjusts the panel widths and surname alignment to fit the lettering.

## Run it

```bash
npm ci
npm run dev
```

Open the local URL, paste one name per line, and click **Generate 3MF**. The app uses the bundled H2D profile, places up to three 275 × 80 mm signs on each plate, and assigns blue to extruder 1 and white to extruder 2.

Open the downloaded file in Bambu Studio and use **Slice all plates** before printing.

The browser uses locally installed Futura when available, with Trebuchet MS and Arial as fallbacks. Use a device with Futura installed for the intended lettering. The sign generator processes its input in the browser.

## Docker

```bash
docker build -t car-signage .
docker run --rm -p 8080:8080 car-signage
```

The container serves the app on port 8080.

## Direct LAN printing (H2D)

The Node deployment serves both the prebuilt app and a same-origin print API. The generator works with LAN printing disabled, which is the default. To run the Node version locally, build with `npm run build:static` and start it with `npm run serve`. The Vinext development server serves the generator UI only.

Use the H2D's supported **LAN Only → Developer Mode (only for 3D printing)** setting and mount USB storage. The Node host must be able to reach the printer's configured MQTT and FTPS ports and its negotiated FTPS passive data ports. Run a single server instance per printer. Configure the following as private environment settings. For Coolify, mount the trusted certificate PEM read-only and use the application's HTTPS origin.

| Variable | Value |
| --- | --- |
| `BAMBU_LAN_PRINT` | `1` enables the print form and endpoints. |
| `BAMBU_IP`, `BAMBU_SERIAL` | One configured printer's private IPv4 address and serial number. |
| `BAMBU_ACCESS_CODE` | The printer's LAN access code. |
| `BAMBU_FTPS_PORT`, `BAMBU_MQTT_PORT` | Defaults to `990` and `8883`. |
| `BAMBU_CA_FILE` | Path to a trusted printer certificate or issuing CA in PEM format. Use an independently verified trust anchor. |
| `BAMBU_TLS_NAME` | Identity in the printer certificate. Defaults to the serial number. |
| `BAMBU_FTPS_CA_FILE`, `BAMBU_MQTT_CA_FILE` | Overrides when the two services present different trust chains. |
| `BAMBU_FTPS_TLS_NAME`, `BAMBU_MQTT_TLS_NAME` | Per-service identity overrides. |
| `SIGNAGE_PRINT_TOKEN` | A separate high-entropy operator token. Generate one with `openssl rand -hex 32`. |
| `SIGNAGE_ORIGIN` | Exact browser origin, such as `https://signage.oncornerstone.app`. Defaults to `http://localhost:8080` for local use. |

Choose a file already sliced for the H2D, specify a plate present in the archive, fill in the AMS mapping in sliced filament order, and confirm the printer is ready. The API limits incoming archives to 128 MiB and checks the selected G-code member. The operator is responsible for verifying the sliced project's printer, nozzle, plate and filament compatibility.

The server sends the original bytes via implicit FTPS, verifies SHA-256 with a `RETR` readback, and issues one MQTT print request. The H2D USB profile uses `file:///media/usb0/` and follows this [H2D protocol implementation](https://github.com/jam90/bambulab_H2D_printing_API/blob/main/bambu_print.py). A matching printer reply means the command was accepted. A status report identifying the uniquely named job is needed to confirm preparation, printing or completion. Job status is in memory. Uploaded files remain on the printer's USB storage.

This profile is tested with mocked FTPS/MQTT and HTTP integration tests. It has yet to be verified on a physical H2D with your firmware and certificates. Firmware requiring a vendor-signed command for LAN printing is unsupported. This workflow does not implement signing, impersonate authorized software, or disable TLS verification. If confirmation is lost, check the printer before resubmitting. The health endpoint at `/healthz` checks the app server.
