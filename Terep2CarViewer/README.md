# Terep2CarViewer

Utility that can visualize Terep2 cars in a browser.
It is planned to be used on https://terep2.wiki.gg/wiki/Index_of_car_skins and https://terep2.wiki.gg/wiki/Index_of_car_models.

It is based on Zi's [TEREP2_DAT_car_model_format](https://github.com/Zi9/Deformerz/blob/master/docs/TEREP2_DAT_car_model_format.md) and Harrison's [terep2vb](https://github.com/harrison3000/terep2vb).

The project contains AI generated code.

## Local usage

Start local webserver:
```bash
python -m http.server
```

Use the URL:

```
http://127.0.0.1:8000/index.html?datFile=cars/models/CAR1.DAT&pcxFile=cars/skins/TEXTURES.PCX&palFile=cars/palette/ORIGINAL.PCX
```

If `datFile` is omitted it is *cars/models/CAR1.DAT*.
If `pcxFile` is omitted it is *cars/skins/TEXTURES.PCX*.
If `palFile` is omitted it is *cars/palette/ORIGINAL.PCX*.
