#include <SDL2/SDL.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#define WIDTH 1024
#define HEIGHT 1024
#define STEPS_PER_FRAME 50000

// Palette for up to 12 states (ARGB8888 format)
static const uint32_t PALETTE[] = {
    0xFF101018, // State 0: Dark background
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

int main(int argc, char *argv[]) {
    // Classic Langton's Ant: "RL"
    // Chaotic / Non-repeating / Symmetric Turmites: "RLR", "LLRR", "RRLLLRLLLRRR", "LRRRRRLLR"
    const char *rule = (argc > 1) ? argv[1] : "RL";
    int num_states = (int)strlen(rule);
    if (num_states < 2 || num_states > 12) {
        fprintf(stderr, "Rule string must be between 2 and 12 characters of 'L' and 'R'.\n");
        return 1;
    }

    if (SDL_Init(SDL_INIT_VIDEO) != 0) {
        fprintf(stderr, "SDL_Init Error: %s\n", SDL_GetError());
        return 1;
    }

    SDL_Window *window = SDL_CreateWindow(
        "Langton's Ant / Turmite (Press 'Q' to Quit, 'R' to Reset)",
        SDL_WINDOWPOS_CENTERED, SDL_WINDOWPOS_CENTERED,
        800, 800,
        SDL_WINDOW_RESIZABLE
    );

    SDL_Renderer *renderer = SDL_CreateRenderer(window, -1, SDL_RENDERER_ACCELERATED | SDL_RENDERER_PRESENTVSYNC);
    SDL_RenderSetLogicalSize(renderer, WIDTH, HEIGHT);

    SDL_Texture *texture = SDL_CreateTexture(
        renderer,
        SDL_PIXELFORMAT_ARGB8888,
        SDL_TEXTUREACCESS_STREAMING,
        WIDTH, HEIGHT
    );

    uint8_t *grid = calloc(WIDTH * HEIGHT, sizeof(uint8_t));
    uint32_t *pixels = malloc(WIDTH * HEIGHT * sizeof(uint32_t));
    for (int i = 0; i < WIDTH * HEIGHT; i++) {
        pixels[i] = PALETTE[0];
    }

    // Ant state: 0=Up, 1=Right, 2=Down, 3=Left
    int ant_x = WIDTH / 2;
    int ant_y = HEIGHT / 2;
    int ant_dir = 0;
    const int dx[4] = {0, 1, 0, -1};
    const int dy[4] = {-1, 0, 1, 0};

    uint64_t total_steps = 0;
    int running = 1;
    SDL_Event event;

    while (running) {
        while (SDL_PollEvent(&event)) {
            if (event.type == SDL_QUIT) {
                running = 0;
            } else if (event.type == SDL_KEYDOWN) {
                if (event.key.keysym.sym == SDLK_q || event.key.keysym.sym == SDLK_ESCAPE) {
                    running = 0;
                } else if (event.key.keysym.sym == SDLK_r) {
                    memset(grid, 0, WIDTH * HEIGHT);
                    for (int i = 0; i < WIDTH * HEIGHT; i++) pixels[i] = PALETTE[0];
                    ant_x = WIDTH / 2;
                    ant_y = HEIGHT / 2;
                    ant_dir = 0;
                    total_steps = 0;
                }
            }
        }

        // Run simulation batch on CPU
        for (int s = 0; s < STEPS_PER_FRAME; s++) {
            int idx = ant_y * WIDTH + ant_x;
            uint8_t state = grid[idx];

            // Turn based on rule character
            if (rule[state] == 'R' || rule[state] == 'r') {
                ant_dir = (ant_dir + 1) & 3;
            } else {
                ant_dir = (ant_dir + 3) & 3; // Equivalent to (ant_dir - 1) mod 4
            }

            // Advance cell state and update pixel buffer directly
            state = (state + 1) % num_states;
            grid[idx] = state;
            pixels[idx] = PALETTE[state];

            // Move forward with toroidal wrap-around
            ant_x = (ant_x + dx[ant_dir] + WIDTH) % WIDTH;
            ant_y = (ant_y + dy[ant_dir] + HEIGHT) % HEIGHT;
        }
        total_steps += STEPS_PER_FRAME;

        // Upload CPU pixel buffer to GPU streaming texture
        SDL_UpdateTexture(texture, NULL, pixels, WIDTH * sizeof(uint32_t));
        SDL_RenderClear(renderer);
        SDL_RenderCopy(renderer, texture, NULL, NULL);
        SDL_RenderPresent(renderer);
    }

    free(grid);
    free(pixels);
    SDL_DestroyTexture(texture);
    SDL_DestroyRenderer(renderer);
    SDL_DestroyWindow(window);
    SDL_Quit();
    return 0;
}

