
/* vim: set ts=4 sw=4 sts=4 et: */

#include <SDL2/SDL.h>
#include <stdint.h>
#include <stdbool.h>
#include <stdlib.h>
#include <time.h>


int WIDTH  =1920/3;
int HEIGHT =1080/3;




// Palette for up to 12 states (ARGB8888 format)
static const uint32_t PALETTE[] = {
    0xFF103018, // State 0: Dark background
    0xFFE63946, // State 1: Red
    0xFFF4A261, // State 2: Orange
    0xFFE9C46A, // State 3: Yellow
    0xFF2A9D8F, // State 4: Teal
    0xFF457B9D, // State 5: Blue
    0xFFA8DADC, // State 6: Light Cyan
    0xFF9B5DE5, // State 7: Purple
    0xFFF15BB5, // State 8: Pink
    0xFF00BBF9, // State 9: Sky Blue
    0xFF00F5D4, // State 10: Mint
    0xFFFFFFFF  // State 11: White
};

void toggleWindowFullscreen(SDL_Window *window) {
    Uint32 fullscreenFlag = SDL_WINDOW_FULLSCREEN_DESKTOP;
    bool isFullscreen = SDL_GetWindowFlags(window) & fullscreenFlag;
    SDL_SetWindowFullscreen(window, isFullscreen ? 0 : fullscreenFlag);
}


// chicken directions
int dirx[8] = { 0, 1, 1, 1, 0,-1,-1, -1}; // x direction for north, ne, east, se, south, sw, west, nw
int diry[8] = {-1,-1, 0, 1, 1, 1, 0, -1}; // y direction for north, ne, east, se, south, sw, west, nw

// color definitions
#define NCOLORS 9

uint32_t colors[NCOLORS] = {0xFF002200, 0xFFFFFF00, 0xFF0000FF, 0xFFFF00FF,0xFF00FFFF,0xFF0066AA,
    0xFF654321,0xFF00FFAA, 0xFF888888

}; // dark green, yellow, blue, magenta, cyan, light blue, brown, turquoise, gray
// rules for chicken movement are driven by what color they are sitting on
int chx, chy, chdir; // chicken position and direction
int OPS_PER_FRAME=1000;
char title[256];

char *chrulestring;
int nrules;

int main(int argc, char *argv[]) {
    if (argc > 1) {
        chrulestring = argv[1];
    } else {
        chrulestring = "RL";
    }
    nrules = strlen(chrulestring);
    printf("Using rules: %s\n", chrulestring);

    SDL_Init(SDL_INIT_VIDEO);

    SDL_Window *window = SDL_CreateWindow(
        "Fast Bitmap", SDL_WINDOWPOS_CENTERED, SDL_WINDOWPOS_CENTERED,
        WIDTH, HEIGHT, SDL_WINDOW_RESIZABLE | SDL_WINDOW_FULLSCREEN_DESKTOP
    );
    SDL_Renderer *renderer = SDL_CreateRenderer(window, -1, SDL_RENDERER_ACCELERATED | SDL_RENDERER_PRESENTVSYNC);
    
    // SDL_TEXTUREACCESS_STREAMING optimizes the texture for frequent CPU-to-GPU uploads
    SDL_Texture *texture = SDL_CreateTexture(
        renderer, SDL_PIXELFORMAT_ARGB8888, SDL_TEXTUREACCESS_STREAMING, WIDTH, HEIGHT
    );
    // pixels are the physical pixels on screen;
    // wcolors are the logical colors (0, 1, 2) that drive the chicken's behavior
    // by keeping a separate array for logical colors, we avoid mapping 
    // the physical colors back to logical colors every time we read the pixel under the chicken
    uint32_t *pixels = calloc(WIDTH * HEIGHT, sizeof(uint32_t)); // allocate memory for pixel data
    uint8_t  *wcolors = calloc(WIDTH * HEIGHT , sizeof(uint8_t)); // allocate memory for logical color data
    for (int i = 0; i < WIDTH * HEIGHT; i++) {
        pixels[i] = PALETTE[0]; // initialize all pixels to color 0 (green)
        wcolors[i] = 0; // initialize all logical colors to 0
    }
    bool running = true;
    bool paused = false;
    SDL_Event event;

    // initialize chicken position and direction
    chx=WIDTH/2;
    chy=HEIGHT/2;
    chdir=2;
    float kfps=0.0;
    uint32_t last_time = -1;
    while (running) {
        uint32_t current_time = SDL_GetTicks();
        if (last_time > 0) {
            uint32_t elapsed_time = current_time - last_time;
            if (elapsed_time > 0) {
                float fps = 1000 / (elapsed_time + 0.0);
                if (kfps == 0.0) kfps = fps;
                kfps = 0.99 * kfps + 0.01 * fps;
                snprintf(title, sizeof(title), "FPS: %.1f", kfps);
                SDL_SetWindowTitle(window, title);
            }
        }
        last_time = current_time;
        
        while (SDL_PollEvent(&event)) {
            if (event.type == SDL_QUIT) {
                running = false;
            } else if (event.type == SDL_KEYDOWN) {
                // Quit when 'q' (or Escape) is pressed
                if (event.key.keysym.sym == SDLK_q || event.key.keysym.sym == SDLK_ESCAPE) {
                    running = false;
                } else if (event.key.keysym.sym == SDLK_SPACE) {
                    paused = !paused;
                } else if (event.key.keysym.sym == SDLK_f) {
                    toggleWindowFullscreen(window);
                } else if (event.key.keysym.sym == SDLK_UP) {
                    OPS_PER_FRAME *= 2; if (OPS_PER_FRAME > 2000000) OPS_PER_FRAME = 2000000;
                } else if (event.key.keysym.sym == SDLK_DOWN) {
                    OPS_PER_FRAME /= 2; if (OPS_PER_FRAME < 1) OPS_PER_FRAME = 1;
                    if (OPS_PER_FRAME < 1) OPS_PER_FRAME = 1;
                } else if (event.key.keysym.sym == SDLK_r) {
                    // reset the simulation
                    for (int i = 0; i < WIDTH * HEIGHT; i++) {
                        pixels[i] = PALETTE[0]; // initialize all pixels to color 0 (green)
                        wcolors[i] = 0; // initialize all logical colors to 0
                    }
                    chx=WIDTH/2;
                    chy=HEIGHT/2;
                    chdir=0;
                }
            }
        }

        if (!paused) {
            // apply rules

            for (int ops = 0; ops < OPS_PER_FRAME; ops++) {
                // read paint under chicken
                uint8_t cuc = wcolors[chy*WIDTH + chx];

                char cturn = chrulestring[cuc]; // turn direction: 1 for right, -1 for left
                cuc = (cuc + 1) % nrules; // update chicken color

                chdir = (chdir + ((cturn=='L'?-1:1) + 8)) % 8; // update chicken direction
                uint32_t wcuc = PALETTE[cuc]; // get the physical color corresponding to the logical color
                pixels[chy*WIDTH + chx] = wcuc; // paint the pixels at current chicken position
                wcolors[chy*WIDTH + chx] = cuc; // update the logical color at current chicken position
               
                // move chicken
                chx = (WIDTH+chx + dirx[chdir]) % WIDTH; // new chicken x position
                chy = (HEIGHT+chy + diry[chdir]) % HEIGHT; // new chicken y position
            }
            // copilot:
            // Q: is there a way to just upload the pixels that changed to the GPU instead of the whole texture?
            // A: Yes, you can use SDL_UpdateTexture with a specific rectangle to update only the portion of the texture that has changed. However, this requires keeping track of which pixels have changed and their bounding box. In this code snippet, the entire texture is being updated for simplicity, but if performance becomes an issue, you could implement a mechanism to track changes and only update those regions.
            // Q: Please 
            // Fast DMA upload to GPU and present
            SDL_UpdateTexture(texture, NULL, pixels, WIDTH * sizeof(uint32_t));
        }
        SDL_RenderCopy(renderer, texture, NULL, NULL);
        SDL_RenderPresent(renderer);
    }
    free(pixels);
    SDL_DestroyTexture(texture);
    SDL_DestroyRenderer(renderer);
    SDL_DestroyWindow(window);
    SDL_Quit();
    return 0;
}





