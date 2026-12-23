"""Célula do Colab que anima as imagens-chave de agradar-b e salario-b (Wan 2.2). Colar e rodar DEPOIS de aparecer "PREPARO OK" na célula de imagens/preparo.
Trocar ESCOLHA pela semente boa de cada imagem (ver a folha). Cada clipe é baixado assim que fica pronto. Conferir a licença e os prompts no README."""
import glob, os, shutil, subprocess, time, traceback
from google.colab import files

ESCOLHA = {'pago': 1, 'vazio': 1, 'aperto': 1, 'moedas': 1}
NEG = 'static, blurry, distorted hands, extra fingers, morphing, text, watermark, subtitles, cartoon, oversaturated, deformed face'
MOV = {
    'pago': 'The man grins and lifts the blank card higher, friends cheer and raise their glasses around him. Subtle handheld camera, slow push in. Realistic, natural motion.',
    'vazio': 'The woman shakes the empty wallet upside down, nothing falls out, she looks up puzzled and sighs. Subtle handheld camera, slow push in. Realistic, natural motion.',
    'aperto': 'The man scrolls the phone with his thumb, his smile fades into worry and he swallows hard, friends keep laughing blurred behind him. Subtle handheld camera, slow push in. Realistic, natural motion.',
    'moedas': 'Coins keep slipping and falling through the gaps between the fingers, bouncing on the table. Locked camera, slow push in. Realistic, natural motion.',
}


def anima(nome, w, h, quadros, saida):
    antes = set(glob.glob('/content/ComfyUI/output/*.mp4'))
    os.chdir('/content/ComfyUI')
    generate_video(  # noqa: F821 (vem do notebook do Isi-dev)
        image_path=f'/content/chaves/{nome}-{ESCOLHA[nome]}.png', positive_prompt=MOV[nome], prompt_assist='none', negative_prompt=NEG,
        width=w, height=h, seed=7, steps=6, end_step1=3, cfg_scale=1, sampler_name='euler', scheduler='simple', frames=quadros, fps=16,
        output_format='mp4', overwrite=False, use_lora=False, use_lora2=False, use_lora3=False, use_lightx2v=True, lightx2v_Strength=3,
        lightx2v_steps=6, use_pusa=True, pusa_Strength=1.5, pusa_steps=6, use_sage_attention=True, enable_flow_shift=True, shift=8,
        enable_flow_shift2=True, shift2=8, rel_l1_thresh=0, start_percent=0.2, end_percent=1.0)
    novo = max(set(glob.glob('/content/ComfyUI/output/*.mp4')) - antes, key=os.path.getctime)
    shutil.copy(novo, f'/content/clipes/{saida}.mp4')
    clear_memory()  # noqa: F821


for nome in MOV:
    try:
        anima(nome, 720, 1280, 49, f'{nome}-16')
        antes = set(glob.glob('/content/clipes/*.mp4'))
        os.chdir('/content/Practical-RIFE')
        q = subprocess.run(['python3', 'inference_video.py', '--multi=2', '--fps=30', f'--video=/content/clipes/{nome}-16.mp4', '--scale=1'], capture_output=True, text=True)
        novo = (set(glob.glob('/content/clipes/*.mp4')) - antes).pop()
        subprocess.run(['ffmpeg', '-v', 'error', '-y', '-i', novo, '-c:v', 'libx264', '-crf', '14', '-pix_fmt', 'yuv420p', '-an', f'/content/clipes/ia-{nome}.mp4'], check=True)
        files.download(f'/content/clipes/ia-{nome}.mp4')
        print('PRONTO', nome)
    except Exception:
        traceback.print_exc()
        break
print('CLIPES TERMINADOS')
