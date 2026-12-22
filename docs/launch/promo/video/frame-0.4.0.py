# Puts a red "NEW IN 0.4.0" bar over the pictures of the new part of walkthrough-0.4.0.film.json.
# Usage, next to the assets/ folder: python3 frame-0.4.0.py <a bold condensed .ttf>. Needs Pillow and ffmpeg.
import subprocess,sys
from PIL import Image,ImageDraw,ImageFont
A='assets/'; W,H,B=3840,2160,190
font=ImageFont.truetype(sys.argv[1],118)
try: font.set_variation_by_axes([900])
except Exception: pass
def bar(title,scale=1):
    b=Image.new('RGB',(W,B),(218,41,28)); d=ImageDraw.Draw(b)
    d.text((90,B//2),'NEW IN 0.4.0',font=font,fill=(243,238,227),anchor='lm')
    d.text((W-90,B//2),title,font=font,fill=(243,238,227),anchor='rm')
    return b
def still(src,out,title,top=0.0):
    im=Image.open(A+src).convert('RGB'); s=W/im.width; im=im.resize((W,round(im.height*s)),Image.LANCZOS)
    c=Image.new('RGB',(W,H),im.getpixel((5,im.height-5))); c.paste(im,(0,B-round(top*im.height))); c.paste(bar(title),(0,0)); c.save(A+out)
still('term-config.png','new-config.png','Every setting, in one file',0.03)
still('term-next.png','new-next.png','What to do next',0.12)
still('rep-setup.png','new-setup.png','How the run was set up')
still('rep-compare.png','new-tab.png','The Compare tab',0.02)
still('term-history.png','new-history.png','Your runs over time',0.12)
still('term-skills.png','new-slash.png','Six slash commands',0.06)
bar('Two runs, compared').resize((1920,95)).save(A+'bar-compare.png')
subprocess.run(['ffmpeg','-v','error','-y','-i',A+'clip-compare.mp4','-i',A+'bar-compare.png','-filter_complex','[0]pad=1920:1175:0:95:color=0x0b1013,crop=1920:1080:0:0[v];[v][1]overlay=0:0','-c:v','libx264','-crf','14','-pix_fmt','yuv420p',A+'new-compare.mp4'],check=True)
